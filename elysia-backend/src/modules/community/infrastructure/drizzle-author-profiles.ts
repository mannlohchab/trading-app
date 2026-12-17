import { eq, sql } from 'drizzle-orm';
import { userProfiles, users } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { AuthorProfile, AuthorProfiles } from '../application/ports';

/** Name, username and picture of a user, from the account and its profile. */
export class DrizzleAuthorProfiles implements AuthorProfiles {
  constructor(private readonly db: AppDatabase) {}

  async find(userId: string): Promise<AuthorProfile | null> {
    const [row] = await this.db
      .select({
        username: users.username, name: users.name, firstName: userProfiles.firstName, lastName: userProfiles.lastName,
        avatar: sql<string | null>`coalesce(${userProfiles.profileImageUrl}, ${users.image})`,
      })
      .from(users)
      .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
      .where(eq(users.id, userId));
    return row ?? null;
  }
}
