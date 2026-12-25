-- Which server instance is currently allowed to generate balls for a match, and until when.
ALTER TABLE matches ADD COLUMN sim_owner TEXT, ADD COLUMN sim_lease_until TIMESTAMPTZ;
