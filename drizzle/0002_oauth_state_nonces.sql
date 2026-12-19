CREATE TABLE "oauth_state_nonces" (
  "nonce" text PRIMARY KEY NOT NULL,
  "provider" text NOT NULL,
  "expires_at" timestamp NOT NULL,
  "consumed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "idx_oauth_state_nonces_expires" ON "oauth_state_nonces" USING btree ("provider","expires_at");
