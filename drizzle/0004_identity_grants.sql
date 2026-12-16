-- Written by hand. Activation codes are looked up by keyed hash before the tenant is known (like the tenant
-- directory), so the table is deliberately not under row-level security. It holds no personal data: only HMACs of
-- the phone or email and hashes of the codes. No DELETE: a used or expired code stays as a record.
GRANT SELECT, INSERT, UPDATE ON "activation_codes" TO vsla_app;
