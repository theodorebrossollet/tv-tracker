-- Written by hand: Prisma generated a rebuild of the whole table here (create,
-- copy, drop, rename). SQLite adds a NOT NULL column in place when its default
-- is a constant, so nothing that holds data has to be copied.

-- AlterTable
ALTER TABLE "Settings" ADD COLUMN "notifyEpisodes" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Settings" ADD COLUMN "notifyMovies" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Settings" ADD COLUMN "notifyPremieresOnly" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Settings" ADD COLUMN "notifyWatchlist" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Settings" ADD COLUMN "notifyHour" INTEGER NOT NULL DEFAULT 18;
ALTER TABLE "Settings" ADD COLUMN "notifyTimeZone" TEXT;
ALTER TABLE "Settings" ADD COLUMN "notifiedOn" TEXT;
