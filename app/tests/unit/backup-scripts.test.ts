import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const cwd = fileURLToPath(new URL('.', import.meta.url));
const hasBash =
	spawnSync('bash', ['-c', 'command -v gzip && command -v tar && test -f backup-drill.sh'], { cwd })
		.status === 0;

describe.skipIf(!hasBash)('deploy/backup.sh and restore.sh', () => {
	it('pass the drill', () => {
		const run = spawnSync('bash', ['backup-drill.sh'], { cwd, encoding: 'utf8' });
		expect(run.stdout + run.stderr).not.toContain('FAIL');
		expect(run.status).toBe(0);
	}, 120_000);
});
