# The schema version is in the database header, and migrations only go forward

The household database carries its schema version in the user version field of the SQLite file header. A second header field holds a fixed application identifier that marks the file as a household database. At start, before any statement is prepared, the server applies the migrations the database lacks, in order (`src/household-migrations.ts`). A table, a column or a stored setting is added by adding one migration at the end, and nowhere else.

Migrations are numbered from 1 without a gap, and a migration never changes once it is on `main`: the hosted preview follows `main`, so `main` is already a deployment. A branch takes the next free number when it merges. Each migration runs in one immediate transaction that also sets the schema version, and the transaction commits only when no row breaks a foreign key. A migration that fails is rolled back, the database stays at the schema version it had, and the server does not start.

Migration 1 is the baseline: the schema as it was when schema versions arrived. It also adopts a database created before schema versions existed, which has no version and already holds the household table, by creating the tables and adding the columns that are absent. That is the only place where anything is created "if absent". Requiring a manual conversion instead was rejected, so that the first start with schema versions is an ordinary start.

The server refuses a database at a higher schema version than its migrations reach, and a file that holds tables but is not a household database. No refusal writes to the file. Opening a newer database anyway was rejected because the server would then write through statements prepared for a schema it does not know.

There is no downgrade. Going back to an earlier version means restoring a backup, or the rollback copy an update keeps ([ADR-0009](0009-backup-encryption-and-recovery.md)).

## Considered Options

- **A version table.** Rejected because the header field can be read before any table exists, which is what tells a new database from one created before schema versions, and because it changes inside the same transaction as the migration that sets it. A table would itself need creating "if absent" at every start.
- **Down-migrations.** Rejected because an update already requires a successful backup and keeps a rollback copy, so a full copy of the earlier data exists whenever going back is needed. A down-migration is a second code path that almost never runs, and it cannot bring back data that the forward migration dropped.
- **Create what is absent at every start, as before.** Each module created its own tables and added its absent columns when it was prepared. It was dropped because it can add but cannot change or remove, it never records which shape a database is in, and it cannot tell a newer database or a foreign file from its own. What is left of it lives in the baseline.

## Consequences

- The application identifier's value, the user version as the schema version, and the baseline's text are permanent. A database keeps the text a table was created with, so the baseline is written exactly as the server wrote it before schema versions, white space included.
- A migration cannot yet rebuild a table that other tables refer to, and rebuilding is the only way to change a `CHECK`. Inside the migration's transaction `PRAGMA foreign_keys = OFF` does nothing, so dropping the old `native_calendar_events` table fires `ON DELETE CASCADE` and deletes every recurrence exception. The foreign key check still passes, because no row is left to break a foreign key. Until [#273](https://github.com/openskyframe/openskyframe/issues/273) gives migrations a safe rebuild, a migration that needs one has to copy the referring rows aside and write them back, and its test has to count them before and after.
- Every change to stored data adds a migration and a recorded database at its schema version. A recorded dump of the schema, compared byte for byte, fails the fast tests when a merged migration is edited.
