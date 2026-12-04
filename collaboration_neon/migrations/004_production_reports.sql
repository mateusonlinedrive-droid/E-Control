-- Additive migration: production entries are separate from spreadsheet records.
CREATE TABLE IF NOT EXISTS demand_store_goals (
 id VARCHAR(36) PRIMARY KEY,
 demand_id VARCHAR(36) NOT NULL REFERENCES demands(id),
 store_name VARCHAR(150) NOT NULL,
 store_key VARCHAR(150) NOT NULL,
 invites_target INTEGER NOT NULL CHECK (invites_target >= 0 AND invites_target <= 1000000),
 samples_target INTEGER NOT NULL CHECK (samples_target >= 0 AND samples_target <= 1000000),
 CHECK (invites_target + samples_target > 0),
 UNIQUE(demand_id,store_key)
);
CREATE TABLE IF NOT EXISTS demand_production (
 id VARCHAR(36) PRIMARY KEY,
 demand_id VARCHAR(36) NOT NULL REFERENCES demands(id),
 goal_id VARCHAR(36) REFERENCES demand_store_goals(id),
 store_name VARCHAR(150) NOT NULL,
 performer_id VARCHAR(36) NOT NULL REFERENCES users(id),
 author_id VARCHAR(36) NOT NULL REFERENCES users(id),
 metric VARCHAR(20) NOT NULL CHECK (metric IN ('invites_sent','samples_approved')),
 quantity INTEGER NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
 performed_on VARCHAR(10) NOT NULL,
 note VARCHAR(1000) NOT NULL,
 client_id VARCHAR(36) NOT NULL,
 request_hash VARCHAR(64) NOT NULL,
 created_at VARCHAR(40) NOT NULL,
 voided_at VARCHAR(40),
 voided_by VARCHAR(36) REFERENCES users(id),
 void_reason VARCHAR(500),
 UNIQUE(author_id,client_id)
);
CREATE INDEX IF NOT EXISTS ix_production_person_day ON demand_production(performer_id,performed_on);
CREATE INDEX IF NOT EXISTS ix_production_demand ON demand_production(demand_id);
CREATE INDEX IF NOT EXISTS ix_production_goal ON demand_production(goal_id);
