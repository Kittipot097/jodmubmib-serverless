// Temporary Cognito users for the smoke scripts. Creating one and signing it in are admin calls,
// so they need the AWS credentials the scripts already use.
import { randomBytes } from "node:crypto";
import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminInitiateAuthCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
} from "@aws-sdk/client-cognito-identity-provider";
import { deleteUserData, REGION, type StackOutputs } from "./aws";

export type TestUser = { id: string; accessToken: string };

const cognito = new CognitoIdentityProviderClient({ region: REGION });

/**
 * Run `fn` with `count` freshly created, signed-in users. The users and everything stored under
 * their ids in the table are deleted afterwards, also when `fn` throws.
 */
export async function withTestUsers(
  { UserPoolId, ScriptsClientId, TableName }: StackOutputs,
  count: number,
  fn: (...users: TestUser[]) => Promise<void>,
): Promise<void> {
  const created: { username: string; id: string }[] = [];
  try {
    const users: TestUser[] = [];
    for (let i = 0; i < count; i += 1) {
      // example.com never receives mail, and SUPPRESS stops Cognito from sending any.
      const email = `smoke-${randomBytes(6).toString("hex")}@example.com`;
      const password = `Aa1${randomBytes(24).toString("base64url")}`;
      const { User } = await cognito.send(
        new AdminCreateUserCommand({
          UserPoolId,
          Username: email,
          MessageAction: "SUPPRESS",
          UserAttributes: [
            { Name: "email", Value: email },
            { Name: "email_verified", Value: "true" },
          ],
        }),
      );
      const id = User?.Attributes?.find((a) => a.Name === "sub")?.Value;
      if (!User?.Username || !id) throw new Error("Cognito returned a user without a sub");
      created.push({ username: User.Username, id });
      await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId, Username: email, Password: password, Permanent: true }));
      const { AuthenticationResult } = await cognito.send(
        new AdminInitiateAuthCommand({
          UserPoolId,
          ClientId: ScriptsClientId,
          AuthFlow: "ADMIN_USER_PASSWORD_AUTH",
          AuthParameters: { USERNAME: email, PASSWORD: password },
        }),
      );
      if (!AuthenticationResult?.AccessToken) throw new Error("Cognito did not sign the test user in");
      users.push({ id, accessToken: AuthenticationResult.AccessToken });
    }
    await fn(...users);
  } finally {
    for (const { username, id } of created) {
      await deleteUserData(TableName, id);
      await cognito.send(new AdminDeleteUserCommand({ UserPoolId, Username: username }));
    }
    console.log(`deleted ${created.length} test user(s) and their data`);
  }
}
