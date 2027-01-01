// Ask the OS for an unused port. Test files run in parallel processes, so picking from a fixed random range collides now and then.
import { createServer } from 'node:net';

export const freePort = () =>
	new Promise<number>((resolve, reject) => {
		const probe = createServer().listen(0, '127.0.0.1', () => {
			const address = probe.address();
			if (address === null || typeof address === 'string') {
				probe.close(() => reject(new Error(`a TCP listener has a port, got ${String(address)}`)));
				return;
			}
			probe.close(() => resolve(address.port));
		});
	});
