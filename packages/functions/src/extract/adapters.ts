import { GetObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { GetCommand, PutCommand, type DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { err, ok } from "@jodmubmib/domain";
import { documentSk, fromDocumentItem, toDocumentItem, userPk, type DocumentItem } from "@jodmubmib/domain/table";
import type { DocumentRepo, ImageSource } from "./process";

function isConditionFailure(error: unknown): boolean {
  return error instanceof Error && error.name === "ConditionalCheckFailedException";
}

/**
 * DynamoDB side of the extract Lambda: access patterns 4 and 5 in docs/data-model.md.
 * Writes are whole-item puts guarded by a condition, so the stored item is always exactly one
 * domain state (no leftover `attempt` on a `needs_review` document).
 */
export function createDynamoDocuments(client: Pick<DynamoDBDocumentClient, "send">, tableName: string): DocumentRepo {
  return {
    async createIfAbsent(doc) {
      try {
        await client.send(
          new PutCommand({ TableName: tableName, Item: toDocumentItem(doc), ConditionExpression: "attribute_not_exists(PK)" }),
        );
      } catch (error) {
        if (!isConditionFailure(error)) throw error;
      }
    },

    async get(userId, documentId) {
      const { Item } = await client.send(
        new GetCommand({ TableName: tableName, Key: { PK: userPk(userId), SK: documentSk(documentId) }, ConsistentRead: true }),
      );
      // Items in this table are written only by code that builds them from domain objects.
      return Item ? fromDocumentItem(Item as DocumentItem) : null;
    },

    async replaceIf(next, expected) {
      const values: Record<string, unknown> = { ":status": expected.status };
      let condition = "#status = :status";
      if (expected.status === "extracting") {
        values[":attempt"] = expected.attempt;
        condition += " AND #attempt = :attempt";
      }
      try {
        await client.send(
          new PutCommand({
            TableName: tableName,
            Item: toDocumentItem(next),
            ConditionExpression: condition,
            ExpressionAttributeNames: { "#status": "status", ...(expected.status === "extracting" && { "#attempt": "attempt" }) },
            ExpressionAttributeValues: values,
          }),
        );
        return true;
      } catch (error) {
        if (isConditionFailure(error)) return false;
        throw error;
      }
    },
  };
}

/** Bedrock accepts images up to 3.75 MB. */
export const MAX_IMAGE_BYTES = 3_750_000;

export function createS3Images(client: Pick<S3Client, "send">, bucket: string): ImageSource {
  return {
    async load(key, format) {
      let object;
      try {
        object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      } catch (error) {
        if (error instanceof Error && error.name === "NoSuchKey") {
          return err({ kind: "image_unavailable", message: `no object at ${key}` });
        }
        throw error;
      }
      if ((object.ContentLength ?? 0) > MAX_IMAGE_BYTES) {
        object.Body?.transformToWebStream().cancel().catch(() => undefined);
        return err({ kind: "image_too_large", message: `${object.ContentLength} bytes, limit ${MAX_IMAGE_BYTES}` });
      }
      if (!object.Body) return err({ kind: "image_unavailable", message: `empty object at ${key}` });
      return ok({ bytes: await object.Body.transformToByteArray(), format });
    },
  };
}
