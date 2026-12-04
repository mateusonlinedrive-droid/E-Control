
CREATE TABLE IF NOT EXISTS teams (
	id VARCHAR(36) NOT NULL, 
	name VARCHAR(60) NOT NULL, 
	name_key VARCHAR(60), 
	archived BOOLEAN NOT NULL, 
	PRIMARY KEY (id), 
	UNIQUE (name_key)
)

;

CREATE TABLE IF NOT EXISTS users (
	id VARCHAR(36) NOT NULL, 
	subject VARCHAR(255), 
	email VARCHAR(254) NOT NULL, 
	name VARCHAR(150) NOT NULL, 
	google_name VARCHAR(150), 
	display_name VARCHAR(80), 
	picture VARCHAR(1000) NOT NULL, 
	role VARCHAR(10) NOT NULL, 
	operational_role VARCHAR(12) CHECK (operational_role IS NULL OR operational_role IN ('account','executor','supervisor')),
	account_id VARCHAR(36),
	team_id VARCHAR(36), 
	enabled BOOLEAN NOT NULL, 
	PRIMARY KEY (id), 
	UNIQUE (subject), 
	UNIQUE (email), 
	FOREIGN KEY(team_id) REFERENCES teams (id),
	FOREIGN KEY(account_id) REFERENCES users (id)
)

;

CREATE TABLE IF NOT EXISTS admin_audit (
	id SERIAL NOT NULL, 
	actor_id VARCHAR(36) NOT NULL, 
	action VARCHAR(40) NOT NULL, 
	target_id VARCHAR(100) NOT NULL, 
	detail VARCHAR(1000) NOT NULL, 
	at VARCHAR(40) NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(actor_id) REFERENCES users (id)
)

;

CREATE TABLE IF NOT EXISTS messages (
	id SERIAL NOT NULL, 
	channel VARCHAR(50) NOT NULL, 
	author_id VARCHAR(36) NOT NULL, 
	body VARCHAR(2000) NOT NULL, 
	sent_at VARCHAR(40) NOT NULL, 
	client_id VARCHAR(36) NOT NULL, 
	PRIMARY KEY (id), 
	UNIQUE (author_id, client_id), 
	FOREIGN KEY(author_id) REFERENCES users (id)
)

;
CREATE INDEX IF NOT EXISTS ix_messages_channel ON messages (channel);
ALTER TABLE teams ADD COLUMN IF NOT EXISTS supervisor_id VARCHAR(36) REFERENCES users(id);
CREATE UNIQUE INDEX IF NOT EXISTS ix_team_supervisor ON teams(supervisor_id);
CREATE INDEX IF NOT EXISTS ix_executor_account ON users(account_id);
CREATE TABLE IF NOT EXISTS demands (
 id VARCHAR(36) PRIMARY KEY,
 team_id VARCHAR(36) NOT NULL REFERENCES teams(id),
 creator_id VARCHAR(36) NOT NULL REFERENCES users(id),
 creator_kind VARCHAR(12) NOT NULL,
 assignee_id VARCHAR(36) NOT NULL REFERENCES users(id),
 title VARCHAR(160) NOT NULL,
 description VARCHAR(4000) NOT NULL,
 brand_name VARCHAR(150) NOT NULL,
 due_date VARCHAR(10) NOT NULL,
 priority VARCHAR(10) NOT NULL CHECK (priority IN ('normal','high','urgent')),
 status VARCHAR(12) NOT NULL CHECK (status IN ('todo','in_progress','completed','cancelled')),
 checklist JSONB NOT NULL DEFAULT '[]',
 version INTEGER NOT NULL DEFAULT 1,
 created_at VARCHAR(40) NOT NULL,
 updated_at VARCHAR(40) NOT NULL,
 completed_at VARCHAR(40),
 client_id VARCHAR(36) NOT NULL,
 request_hash VARCHAR(64) NOT NULL,
 UNIQUE(creator_id,client_id)
);
CREATE INDEX IF NOT EXISTS ix_demands_team_due ON demands(team_id,due_date);
CREATE INDEX IF NOT EXISTS ix_demands_assignee_status ON demands(assignee_id,status);
CREATE TABLE IF NOT EXISTS demand_events (
 id SERIAL PRIMARY KEY,
 demand_id VARCHAR(36) NOT NULL REFERENCES demands(id),
 actor_id VARCHAR(36) NOT NULL REFERENCES users(id),
 kind VARCHAR(40) NOT NULL,
 detail VARCHAR(500) NOT NULL,
 at VARCHAR(40) NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_demand_events_task ON demand_events(demand_id,id);
CREATE TABLE IF NOT EXISTS demand_comments (
 id SERIAL PRIMARY KEY,
 demand_id VARCHAR(36) NOT NULL REFERENCES demands(id),
 author_id VARCHAR(36) NOT NULL REFERENCES users(id),
 body VARCHAR(2000) NOT NULL,
 client_id VARCHAR(36) NOT NULL,
 at VARCHAR(40) NOT NULL,
 UNIQUE(author_id,client_id)
);
CREATE INDEX IF NOT EXISTS ix_demand_comments_task ON demand_comments(demand_id,id);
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
