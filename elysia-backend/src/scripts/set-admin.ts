// Makes an account an administrator, or takes that away: `bun run admin:set <email> [on|off]`.
// This is how the first administrator is made; after that the admin panel can do it.
import { closeDatabase, db } from '../db/client';
import { createAdminModule } from '../modules/admin';

const [email, flag = 'on'] = process.argv.slice(2);
if (!email || !['on', 'off'].includes(flag)) {
  console.error('Usage: bun run admin:set <email> [on|off]');
  process.exit(2);
}
const unused = async () => { throw new Error('not used by this command'); };
try {
  const admin = createAdminModule({ db, requireActiveUser: unused, hashPassword: unused });
  const result = await admin.service.setRoleByEmail(email, flag === 'on' ? 'ADMIN' : 'USER');
  if (result === 'OK') {
    console.log(flag === 'on' ? `${email} is now an administrator: open /admin in the web app.` : `${email} is not an administrator.`);
  } else {
    console.error(result === 'NOT_FOUND' ? `No account with the email ${email}. Sign up first, then run this again.` : `${email} is suspended or deleted.`);
    process.exitCode = 1;
  }
} finally {
  await closeDatabase();
}
