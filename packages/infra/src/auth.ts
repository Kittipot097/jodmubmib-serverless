import { Duration, Fn, RemovalPolicy, Stack } from "aws-cdk-lib";
import * as cognito from "aws-cdk-lib/aws-cognito";
import { Construct } from "constructs";

export type SignInProps = {
  /** Where the web app is served; each origin gets a callback and a sign-out address. */
  webOrigins: string[];
};

/**
 * Who may use the app (ADR 0008). Accounts are created by an administrator only: every upload
 * costs a model call, so a stranger must not be able to sign up.
 */
export class SignIn extends Construct {
  readonly userPool: cognito.UserPool;
  readonly webClient: cognito.UserPoolClient;
  readonly scriptsClient: cognito.UserPoolClient;
  readonly domain: cognito.UserPoolDomain;

  constructor(scope: Construct, id: string, props: SignInProps) {
    super(scope, id);

    this.userPool = new cognito.UserPool(this, "Users", {
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      signInCaseSensitive: false,
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      passwordPolicy: { minLength: 12, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: false },
      // Portfolio stack, like the table: `cdk destroy` leaves nothing behind.
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // A public client with PKCE: there is no client secret to store, leak or rotate.
    this.webClient = this.userPool.addClient("Web", {
      generateSecret: false,
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID],
        callbackUrls: props.webOrigins.map((origin) => `${origin}/auth/callback`),
        logoutUrls: props.webOrigins.map((origin) => `${origin}/sign-in`),
      },
      supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.COGNITO],
      preventUserExistenceErrors: true,
      enableTokenRevocation: true,
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
    });

    // No direct password sign-in; the hosted page is the only way in. The L2 construct leaves the
    // property out when no flow is chosen, and Cognito then enables SRP password sign-in.
    (this.webClient.node.defaultChild as cognito.CfnUserPoolClient).explicitAuthFlows = ["ALLOW_REFRESH_TOKEN_AUTH"];

    // For the smoke scripts. The admin password flow needs AWS credentials with
    // cognito-idp:AdminInitiateAuth, so knowing this client's id gives nobody a way in.
    this.scriptsClient = this.userPool.addClient("Scripts", {
      generateSecret: false,
      authFlows: { adminUserPassword: true },
      disableOAuth: true,
      preventUserExistenceErrors: true,
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.hours(1),
    });

    // Domain prefixes are unique per Region across all AWS accounts, so add a part of the stack id.
    const suffix = Fn.select(0, Fn.split("-", Fn.select(2, Fn.split("/", Stack.of(this).stackId))));
    this.domain = this.userPool.addDomain("Domain", {
      cognitoDomain: { domainPrefix: `jodmubmib-${suffix}` },
      managedLoginVersion: cognito.ManagedLoginVersion.NEWER_MANAGED_LOGIN,
    });
    // Managed login shows an error page until the client has a style; this is Cognito's default one.
    new cognito.CfnManagedLoginBranding(this, "WebBranding", {
      userPoolId: this.userPool.userPoolId,
      clientId: this.webClient.userPoolClientId,
      useCognitoProvidedValues: true,
    });
  }
}
