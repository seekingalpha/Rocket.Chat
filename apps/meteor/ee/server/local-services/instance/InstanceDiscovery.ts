export type InstancePeer = {
	_id: string;
	extraInformation: { host: string; tcpPort: number };
};

type DiscoveryOptions = {
	localId: string;
	interval: number;
	findPeers: () => Promise<InstancePeer[]>;
	hasPeer: (id: string) => boolean;
	connect: (peer: InstancePeer) => void;
	disconnect: (id: string) => void;
	onError: (error: unknown) => void;
};

/** Reconcile the registry even after database outages, without depending on a live change stream. */
export class InstanceDiscovery {
	private stopped = false;

	private timer?: ReturnType<typeof setTimeout>;

	private peers = new Set<string>();

	constructor(private readonly options: DiscoveryOptions) {}

	async start(): Promise<void> {
		await this.refresh();
	}

	stop(): void {
		this.stopped = true;
		clearTimeout(this.timer);
	}

	private async refresh(): Promise<void> {
		try {
			const records = await this.options.findPeers();
			if (this.stopped) {
				return;
			}

			const peers = new Set<string>();
			for (const record of records) {
				if (record._id === this.options.localId || !record.extraInformation?.host || !record.extraInformation?.tcpPort) {
					continue;
				}
				peers.add(record._id);
				// Re-adding a known Moleculer node resets its availability and gossip sequence.
				if (!this.options.hasPeer(record._id)) {
					this.options.connect(record);
				}
			}
			for (const id of this.peers) {
				if (!peers.has(id)) {
					this.options.disconnect(id);
				}
			}
			this.peers = peers;
		} catch (error) {
			if (!this.stopped) {
				this.options.onError(error);
			}
		} finally {
			if (!this.stopped) {
				// Schedule after completion so slow or failing database reads never overlap.
				this.timer = setTimeout(() => void this.refresh(), this.options.interval);
				this.timer.unref();
			}
		}
	}
}
