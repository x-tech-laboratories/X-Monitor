// `npm run hash-password [file]`: asks for the owner's password and writes it to the accounts file given (password.hash
// by default), which X_MONITOR_PASSWORD_HASH_FILE then names; `<name> <file>` also names the owner for single sign-on.

import { hash_password_command } from "@x-tech-laboratories/x-app/server/hash_password";

await hash_password_command("X_MONITOR_PASSWORD_HASH_FILE");
