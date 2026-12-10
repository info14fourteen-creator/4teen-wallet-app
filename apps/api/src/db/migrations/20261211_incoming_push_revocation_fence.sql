-- Keep the column nullable during a rolling release. The fenced API will
-- accept only challenges issued with a scope; pre-cutover proofs must refresh.
ALTER TABLE incoming_push_challenges ADD COLUMN IF NOT EXISTS subscription_scope text;
CREATE INDEX IF NOT EXISTS incoming_push_challenges_by_subscription
  ON incoming_push_challenges(subscription_scope) WHERE subscription_scope IS NOT NULL;
