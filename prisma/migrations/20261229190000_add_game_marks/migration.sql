-- Which admins have selected each game of a draft week.
CREATE TABLE "GameMark" (
    "id" TEXT NOT NULL,
    "gameId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GameMark_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GameMark_gameId_userId_key" ON "GameMark"("gameId", "userId");

ALTER TABLE "GameMark" ADD CONSTRAINT "GameMark_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "Game"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GameMark" ADD CONSTRAINT "GameMark_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
