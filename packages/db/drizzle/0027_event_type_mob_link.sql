-- Link to Mob: "required" means the mob's DKP values apply too, so a type that needs a mob is also mob specific.
UPDATE "event_templates" SET "mob_specific" = true WHERE "requires_mob" AND NOT "mob_specific";
