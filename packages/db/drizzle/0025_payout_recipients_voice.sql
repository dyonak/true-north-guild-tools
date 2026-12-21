-- Every payout now goes to whoever is on that check or kill (the "everyone who attended" option was removed).
UPDATE "payout_types" SET "recipients" = 'voice' WHERE "recipients" <> 'voice';
