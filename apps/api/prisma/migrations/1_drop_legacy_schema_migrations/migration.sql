-- Removes the bookkeeping table of the plain-SQL migration runner used before Prisma (S1).
-- Prisma Migrate records applied migrations in _prisma_migrations instead.
-- On a clean database the table never existed, so this is a no-op there.
DROP TABLE IF EXISTS schema_migrations;
