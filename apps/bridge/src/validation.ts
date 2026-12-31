import { sValidator } from "@hono/standard-validator";

import { assertHttp } from "./errors.ts";

type IStandardSchema = Parameters<typeof sValidator>[1];

type IValidationOptions<Schema extends IStandardSchema> = {
  readonly schema: Schema;
  readonly message?: string | undefined;
};

const createHook =
  (message: string) => (result: { readonly success: boolean }) => {
    assertHttp(result.success, { message, status: 400 });
  };

export const validateJson = <Schema extends IStandardSchema>({
  schema,
  message = "invalid input",
}: IValidationOptions<Schema>) => {
  return sValidator("json", schema, createHook(message));
};

export const validateQuery = <Schema extends IStandardSchema>({
  schema,
  message = "invalid input",
}: IValidationOptions<Schema>) => {
  return sValidator("query", schema, createHook(message));
};
