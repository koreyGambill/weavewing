import { makeSecretProviderDefinitionRegistry } from "@weave/secret-provider-core/shared/definition";
import * as OnePassword from "@weave/secret-provider-onepassword/shared/definition";

export const builtInSecretProviderDefinitions = makeSecretProviderDefinitionRegistry([
  OnePassword.definition,
]);
