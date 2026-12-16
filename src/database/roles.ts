import pg from 'pg';

/**
 * Creates (or updates) the login role the API connects as: a member of vsla_app, so the grants from migration 0001
 * apply, and NOBYPASSRLS, so row-level security always applies. Idempotent; run after the migrations, which create
 * vsla_app. Coolify's migrate step calls it with APP_DB_PASSWORD, so no one runs role SQL by hand.
 */
export async function ensureAppRole(ownerUrl: string, password: string, name = 'vsla_api') {
	if (password.length < 16) throw new Error('the app role password must be at least 16 characters');
	const client = new pg.Client({ connectionString: ownerUrl });
	await client.connect();
	try {
		const role = client.escapeIdentifier(name);
		const secret = client.escapeLiteral(password);
		const { rowCount } = await client.query('select 1 from pg_roles where rolname = $1', [name]);
		await client.query(
			rowCount
				? `alter role ${role} with login nobypassrls password ${secret}`
				: `create role ${role} with login nobypassrls password ${secret}`,
		);
		await client.query(`grant vsla_app to ${role}`);
	} finally {
		await client.end();
	}
}
