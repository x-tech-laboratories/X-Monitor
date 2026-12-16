// `npm run hash-password [file]`: asks for the owner's password and writes its line to the accounts file given or named
// by X_MONITOR_PASSWORD_HASH_FILE, or prints it when neither is given.

import { hash_password_command } from "@x-tech-laboratories/x-app/server/hash_password";

await hash_password_command("X_MONITOR_PASSWORD_HASH_FILE");
