CREATE TABLE "ai_triages" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"signal_id" text NOT NULL,
	"intent_score" integer NOT NULL,
	"buying_stage" text NOT NULL,
	"priority" text NOT NULL,
	"confidence" real NOT NULL,
	"pain_points" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"recommended_angle" text NOT NULL,
	"human_review_draft_reply" text NOT NULL,
	"edited_draft_reply" text,
	"model_mode" text NOT NULL,
	"model_id" text NOT NULL,
	"credit_cost" integer NOT NULL,
	"reservation_id" text,
	"human_approved_at" timestamp with time zone,
	"human_approved_by_role" text,
	"reply_copied_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_triages_tenant_signal_unique" UNIQUE("tenant_id","signal_id"),
	CONSTRAINT "ai_triages_intent_score_check" CHECK ("ai_triages"."intent_score" BETWEEN 0 AND 100),
	CONSTRAINT "ai_triages_confidence_check" CHECK ("ai_triages"."confidence" >= 0 AND "ai_triages"."confidence" <= 1),
	CONSTRAINT "ai_triages_buying_stage_check" CHECK ("ai_triages"."buying_stage" IN ('awareness','consideration','evaluation','decision')),
	CONSTRAINT "ai_triages_priority_check" CHECK ("ai_triages"."priority" IN ('low','medium','high','urgent')),
	CONSTRAINT "ai_triages_model_mode_check" CHECK ("ai_triages"."model_mode" IN ('zero_key','byok')),
	CONSTRAINT "ai_triages_human_approved_by_role_check" CHECK ("ai_triages"."human_approved_by_role" IS NULL OR "ai_triages"."human_approved_by_role" IN ('Owner','Analyst','Viewer'))
);
--> statement-breakpoint
CREATE TABLE "credit_accounts" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"available_balance" integer NOT NULL,
	"reserved_balance" integer NOT NULL,
	"monthly_spent" integer NOT NULL,
	"monthly_period" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_accounts_available_balance_check" CHECK ("credit_accounts"."available_balance" >= 0),
	CONSTRAINT "credit_accounts_reserved_balance_check" CHECK ("credit_accounts"."reserved_balance" >= 0),
	CONSTRAINT "credit_accounts_monthly_spent_check" CHECK ("credit_accounts"."monthly_spent" >= 0)
);
--> statement-breakpoint
CREATE TABLE "credit_ledger" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"reservation_id" text,
	"entry_type" text NOT NULL,
	"delta_available" integer NOT NULL,
	"delta_reserved" integer NOT NULL,
	"available_after" integer NOT NULL,
	"reserved_after" integer NOT NULL,
	"action_type" text NOT NULL,
	"actor_role" text NOT NULL,
	"reason" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_ledger_available_after_check" CHECK ("credit_ledger"."available_after" >= 0),
	CONSTRAINT "credit_ledger_reserved_after_check" CHECK ("credit_ledger"."reserved_after" >= 0),
	CONSTRAINT "credit_ledger_entry_type_check" CHECK ("credit_ledger"."entry_type" IN ('grant','reserve','commit','refund','adjustment')),
	CONSTRAINT "credit_ledger_actor_role_check" CHECK ("credit_ledger"."actor_role" IN ('Owner','Analyst','Viewer'))
);
--> statement-breakpoint
CREATE TABLE "credit_reservations" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"action_type" text NOT NULL,
	"amount" integer NOT NULL,
	"status" text NOT NULL,
	"monthly_period" text NOT NULL,
	"reference_type" text NOT NULL,
	"reference_id" text NOT NULL,
	"target_signal_id" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "credit_reservations_tenant_ref_unique" UNIQUE("tenant_id","reference_type","reference_id"),
	CONSTRAINT "credit_reservations_amount_check" CHECK ("credit_reservations"."amount" > 0),
	CONSTRAINT "credit_reservations_status_check" CHECK ("credit_reservations"."status" IN ('reserved','committed','refunded')),
	CONSTRAINT "credit_reservations_reference_type_check" CHECK ("credit_reservations"."reference_type" IN ('job','ai_triage'))
);
--> statement-breakpoint
CREATE TABLE "crm_audit_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"actor_role" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"action" text NOT NULL,
	"from_state" text,
	"to_state" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_audit_logs_actor_role_check" CHECK ("crm_audit_logs"."actor_role" IN ('Owner','Analyst','Viewer'))
);
--> statement-breakpoint
CREATE TABLE "crm_leads" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"signal_id" text,
	"triage_id" text,
	"company_or_handle" text NOT NULL,
	"title" text NOT NULL,
	"source" text NOT NULL,
	"stage" text NOT NULL,
	"estimated_value_usd" integer DEFAULT 0 NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"next_action" text,
	"approved_reply_snapshot" text,
	"reply_approved_at" timestamp with time zone,
	"reply_copied_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_leads_stage_check" CHECK ("crm_leads"."stage" IN ('New','Qualified','Contacted','Booked','Archived')),
	CONSTRAINT "crm_leads_estimated_value_check" CHECK ("crm_leads"."estimated_value_usd" >= 0)
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"tenant_id" text NOT NULL,
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"response_status" integer,
	"response_body" jsonb,
	"resource_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "idempotency_keys_pk" PRIMARY KEY("tenant_id","scope","key")
);
--> statement-breakpoint
CREATE TABLE "job_queue" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"monitor_id" text,
	"job_type" text NOT NULL,
	"status" text NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text,
	"reservation_id" text,
	"retried_by_job_id" text,
	"credit_cost" integer NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"lease_expires_at" timestamp with time zone,
	"worker_id" text,
	"last_error" text,
	"result_summary" jsonb,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_queue_job_type_check" CHECK ("job_queue"."job_type" IN ('monitor_run','ai_triage_batch')),
	CONSTRAINT "job_queue_status_check" CHECK ("job_queue"."status" IN ('queued','running','completed','failed','dead_letter','canceled')),
	CONSTRAINT "job_queue_attempts_check" CHECK ("job_queue"."attempts" >= 0 AND "job_queue"."max_attempts" >= 1 AND "job_queue"."attempts" <= "job_queue"."max_attempts"),
	CONSTRAINT "job_queue_credit_cost_check" CHECK ("job_queue"."credit_cost" >= 0)
);
--> statement-breakpoint
CREATE TABLE "monitors" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"source" text NOT NULL,
	"keywords" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"competitors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"target_url" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"cadence_minutes" integer DEFAULT 60 NOT NULL,
	"last_run_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monitors_source_check" CHECK ("monitors"."source" IN ('reddit','github_issues','hacker_news','product_hunt','web_community','http_feed')),
	CONSTRAINT "monitors_cadence_minutes_check" CHECK ("monitors"."cadence_minutes" >= 5)
);
--> statement-breakpoint
CREATE TABLE "rate_limit_hits" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"bucket" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signals" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"monitor_id" text,
	"job_id" text,
	"source" text NOT NULL,
	"external_id" text NOT NULL,
	"url" text NOT NULL,
	"author" text NOT NULL,
	"community" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"matched_keywords" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"competitor_mentions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"engagement_score" integer DEFAULT 0 NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"ingested_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signals_tenant_source_external_unique" UNIQUE("tenant_id","source","external_id"),
	CONSTRAINT "signals_source_check" CHECK ("signals"."source" IN ('reddit','github_issues','hacker_news','product_hunt','web_community','http_feed'))
);
--> statement-breakpoint
CREATE TABLE "tenant_settings" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"per_run_credit_cap" integer NOT NULL,
	"monthly_credit_cap" integer NOT NULL,
	"rate_limit_per_minute" integer NOT NULL,
	"low_balance_threshold_pct" integer DEFAULT 20 NOT NULL,
	"allow_http_feed" boolean DEFAULT false NOT NULL,
	"updated_by_role" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_settings_per_run_cap_check" CHECK ("tenant_settings"."per_run_credit_cap" >= 1),
	CONSTRAINT "tenant_settings_monthly_cap_check" CHECK ("tenant_settings"."monthly_credit_cap" >= "tenant_settings"."per_run_credit_cap"),
	CONSTRAINT "tenant_settings_rate_limit_check" CHECK ("tenant_settings"."rate_limit_per_minute" >= 1),
	CONSTRAINT "tenant_settings_low_balance_pct_check" CHECK ("tenant_settings"."low_balance_threshold_pct" BETWEEN 1 AND 90),
	CONSTRAINT "tenant_settings_updated_by_role_check" CHECK ("tenant_settings"."updated_by_role" IN ('Owner','Analyst','Viewer'))
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"industry" text NOT NULL,
	"domain" text NOT NULL,
	"product_summary" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenants_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "ai_triages" ADD CONSTRAINT "ai_triages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_triages" ADD CONSTRAINT "ai_triages_signal_id_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_triages" ADD CONSTRAINT "ai_triages_reservation_id_credit_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."credit_reservations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_accounts" ADD CONSTRAINT "credit_accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_reservation_id_credit_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."credit_reservations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_reservations" ADD CONSTRAINT "credit_reservations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_reservations" ADD CONSTRAINT "credit_reservations_target_signal_id_signals_id_fk" FOREIGN KEY ("target_signal_id") REFERENCES "public"."signals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_audit_logs" ADD CONSTRAINT "crm_audit_logs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_signal_id_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_triage_id_ai_triages_id_fk" FOREIGN KEY ("triage_id") REFERENCES "public"."ai_triages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_queue" ADD CONSTRAINT "job_queue_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_queue" ADD CONSTRAINT "job_queue_monitor_id_monitors_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "public"."monitors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_queue" ADD CONSTRAINT "job_queue_reservation_id_credit_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."credit_reservations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitors" ADD CONSTRAINT "monitors_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_limit_hits" ADD CONSTRAINT "rate_limit_hits_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signals" ADD CONSTRAINT "signals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signals" ADD CONSTRAINT "signals_monitor_id_monitors_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "public"."monitors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signals" ADD CONSTRAINT "signals_job_id_job_queue_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."job_queue"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD CONSTRAINT "tenant_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_triages_tenant_intent_score_idx" ON "ai_triages" USING btree ("tenant_id","intent_score" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "credit_ledger_tenant_created_at_idx" ON "credit_ledger" USING btree ("tenant_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "credit_reservations_active_triage_signal_uidx" ON "credit_reservations" USING btree ("tenant_id","target_signal_id") WHERE "credit_reservations"."reference_type" = 'ai_triage' AND "credit_reservations"."status" = 'reserved' AND "credit_reservations"."target_signal_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "credit_reservations_tenant_status_expires_idx" ON "credit_reservations" USING btree ("tenant_id","status","expires_at");--> statement-breakpoint
CREATE INDEX "crm_audit_logs_tenant_created_at_idx" ON "crm_audit_logs" USING btree ("tenant_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "crm_audit_logs_tenant_entity_idx" ON "crm_audit_logs" USING btree ("tenant_id","entity_type","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "crm_leads_tenant_signal_uidx" ON "crm_leads" USING btree ("tenant_id","signal_id") WHERE "crm_leads"."signal_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "crm_leads_tenant_stage_updated_idx" ON "crm_leads" USING btree ("tenant_id","stage","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "job_queue_queued_claim_idx" ON "job_queue" USING btree ("priority" DESC NULLS LAST,"run_at","created_at") WHERE "job_queue"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "job_queue_running_lease_idx" ON "job_queue" USING btree ("lease_expires_at") WHERE "job_queue"."status" = 'running';--> statement-breakpoint
CREATE INDEX "job_queue_tenant_created_at_idx" ON "job_queue" USING btree ("tenant_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "monitors_tenant_active_source_idx" ON "monitors" USING btree ("tenant_id","is_active","source");--> statement-breakpoint
CREATE INDEX "rate_limit_hits_tenant_bucket_created_idx" ON "rate_limit_hits" USING btree ("tenant_id","bucket","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "signals_tenant_published_at_idx" ON "signals" USING btree ("tenant_id","published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "signals_tenant_source_ingested_idx" ON "signals" USING btree ("tenant_id","source","ingested_at" DESC NULLS LAST);