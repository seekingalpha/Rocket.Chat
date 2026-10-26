import { expect } from 'chai';
import { afterEach, beforeEach, describe, it } from 'mocha';
import sinon from 'sinon';

import type { InstancePeer } from '../../../../../../../../server/local-services/instance/InstanceDiscovery';
import { InstanceDiscovery } from '../../../../../../../../server/local-services/instance/InstanceDiscovery';

describe('InstanceDiscovery', () => {
	let clock: sinon.SinonFakeTimers;
	let discovery: InstanceDiscovery;
	const peer = (id: string): InstancePeer => ({ _id: id, extraInformation: { host: '10.0.0.1', tcpPort: 3001 } });
	let findPeers: sinon.SinonStub;
	let hasPeer: sinon.SinonStub;
	let connect: sinon.SinonSpy;
	let disconnect: sinon.SinonSpy;
	let onError: sinon.SinonSpy;

	beforeEach(() => {
		clock = sinon.useFakeTimers();
		findPeers = sinon.stub().resolves([]);
		hasPeer = sinon.stub().returns(false);
		connect = sinon.spy();
		disconnect = sinon.spy();
		onError = sinon.spy();
		discovery = new InstanceDiscovery({ localId: 'local', interval: 10000, findPeers, hasPeer, connect, disconnect, onError });
	});

	afterEach(() => {
		discovery.stop();
		clock.restore();
	});

	it('discovers existing peers at startup, excluding self and records without TCP endpoints', async () => {
		findPeers.resolves([peer('local'), peer('existing'), { _id: 'nats', extraInformation: { host: '10.0.0.2' } }]);
		await discovery.start();
		expect(connect.args).to.deep.equal([[peer('existing')]]);
	});

	it('retains peers during an outage, then discovers new peers and removes departed peers after recovery', async () => {
		findPeers.onCall(0).resolves([peer('old')]);
		findPeers.onCall(1).rejects(new Error('MongoServerSelectionError'));
		findPeers.onCall(2).rejects(new Error('MongoServerSelectionError'));
		findPeers.onCall(3).resolves([peer('spot')]);
		await discovery.start();
		await clock.tickAsync(20000);
		expect(onError.callCount).to.equal(2);
		expect(disconnect.called).to.equal(false);
		await clock.tickAsync(10000);
		expect(connect.lastCall.args).to.deep.equal([peer('spot')]);
		expect(disconnect.args).to.deep.equal([['old']]);
	});

	it('preserves known broker nodes but rediscovers nodes the broker has forgotten', async () => {
		findPeers.resolves([peer('existing')]);
		hasPeer.returns(true);
		await discovery.start();
		await clock.tickAsync(10000);
		expect(connect.called).to.equal(false);
		hasPeer.returns(false);
		await clock.tickAsync(10000);
		expect(connect.args).to.deep.equal([[peer('existing')]]);
	});

	it('retries even when the initial registry read fails', async () => {
		findPeers.onCall(0).rejects(new Error('unavailable'));
		findPeers.onCall(1).resolves([peer('existing')]);
		await discovery.start();
		await clock.tickAsync(10000);
		expect(connect.args).to.deep.equal([[peer('existing')]]);
	});

	it('does not overlap slow database reads', async () => {
		let resolve!: (peers: InstancePeer[]) => void;
		findPeers.returns(new Promise<InstancePeer[]>((done) => (resolve = done)));
		const starting = discovery.start();
		await clock.tickAsync(60000);
		expect(findPeers.callCount).to.equal(1);
		resolve([]);
		await starting;
		await clock.tickAsync(9999);
		expect(findPeers.callCount).to.equal(1);
		await clock.tickAsync(1);
		expect(findPeers.callCount).to.equal(2);
	});

	it('does not apply an in-flight read or schedule more reads after shutdown', async () => {
		let resolve!: (peers: InstancePeer[]) => void;
		findPeers.returns(new Promise<InstancePeer[]>((done) => (resolve = done)));
		const starting = discovery.start();
		discovery.stop();
		resolve([peer('late')]);
		await starting;
		await clock.tickAsync(30000);
		expect(connect.called).to.equal(false);
		expect(findPeers.callCount).to.equal(1);
	});

	it('cancels scheduled reconciliation on shutdown', async () => {
		await discovery.start();
		discovery.stop();
		await clock.tickAsync(30000);
		expect(findPeers.callCount).to.equal(1);
	});
});
