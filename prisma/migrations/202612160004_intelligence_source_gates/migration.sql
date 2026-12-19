-- Stage gates only. No new collectors and no changes to existing approvals.
INSERT INTO intelligence.policy(source, enabled) VALUES ('social', false), ('consumer', false)
ON CONFLICT (source) DO NOTHING;
