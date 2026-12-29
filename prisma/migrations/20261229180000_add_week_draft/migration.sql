-- Defaults to false so existing weeks, and any created by the code running
-- before this is deployed, stay visible.
ALTER TABLE "Week" ADD COLUMN "isDraft" BOOLEAN NOT NULL DEFAULT false;
