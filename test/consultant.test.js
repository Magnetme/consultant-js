'use strict';

const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const http = require('node:http');
const {describe, it} = require('node:test');
const {setTimeout : delay} = require('node:timers/promises');
const {promisify} = require('node:util');

const {config, initialize, service} = require('../out');
const {keyApplies, parseKey} = require('../out/key-parser');

const encode = value => Buffer.from(value).toString('base64');

async function startConsul(test, handler) {
	const server = http.createServer(handler);
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	test.after(() => new Promise(resolve => server.close(resolve)));
	return `http://127.0.0.1:${server.address().port}`;
}

function sendJson(response, body) {
	response.writeHead(200, {'content-type' : 'application/json'});
	response.end(JSON.stringify(body));
}

describe('configuration', () => {
	it('parses keys and matches service identifiers', () => {
		assert.deepEqual(parseKey('apps/api/property', 'apps'), {
			key : 'property',
			name : 'api'
		});
		assert.equal(parseKey('other/api/property', 'apps'), undefined);
		assert.equal(keyApplies({name : 'api', dataCenter : 'test'}, {
			name : 'api',
			dataCenter : 'test'
		}), true);
		assert.equal(keyApplies({name : 'api', dataCenter : 'production'}, {
			name : 'api',
			dataCenter : 'test'
		}), false);
	});

	it('loads properties and publishes updates from Consul', async test => {
		let configRequest = 0;
		const consulHost = await startConsul(test, (request, response) => {
			if (request.url === '/v1/agent/self') {
				sendJson(response, {Config : {Datacenter : 'test', NodeName : 'localhost'}});
				return;
			}

			configRequest += 1;
			const values = configRequest === 1
				? [
					{Key : 'apps/api/message', Value : encode('hello')},
					{Key : 'apps/api/oauth.client.scopes', Value : null},
					{Key : 'apps/api/remove-me', Value : encode('temporary')},
					{Key : 'apps/other/ignored', Value : encode('not for api')}
				]
				: [
					{Key : 'apps/api/message', Value : encode('updated')},
					{Key : 'apps/api/oauth.client.scopes', Value : encode('users:view')},
					{Key : 'apps/api/added', Value : encode('new')}
				];
			sendJson(response, values);
		});

		const configuration = await config({
			consulHost,
			prefix : 'apps',
			service : {name : 'api', instance : 'api-1'}
		});
		test.after(() => configuration.stop());

		assert.deepEqual(configuration.getProperties(), {
			message : 'hello',
			'oauth.client.scopes' : '',
			'remove-me' : 'temporary'
		});

		const updatedProperties = await new Promise((resolve, reject) => {
			const timeout = setTimeout(() => reject(new Error('Timed out waiting for configuration update')), 2000);
			configuration.register(properties => {
				clearTimeout(timeout);
				resolve(properties);
			});
		});

		assert.deepEqual(updatedProperties, {
			message : 'updated',
			'oauth.client.scopes' : 'users:view',
			added : 'new'
		});
		assert.deepEqual(configuration.getProperties(), updatedProperties);
	});
});

describe('startup', () => {
	for (const method of ['config', 'initialize']) {
		for (const failure of [404, 503, 'invalid JSON', 'invalid configuration', 'connection reset']) {
			it(`${method}() rejects on initial ${failure} and lets the process exit without a poller`, async test => {
				const requests = [];
				const consulHost = await startConsul(test, (request, response) => {
					requests.push(request.url);
					if (request.url === '/v1/agent/self') {
						sendJson(response, {Config : {Datacenter : 'test', NodeName : 'node-1'}});
					}
					else if (failure === 'connection reset') {
						request.socket.destroy();
					}
					else if (failure === 'invalid configuration') {
						sendJson(response, {unexpected : 'private-value'});
					}
					else {
						response.writeHead(typeof failure === 'number' ? failure : 200);
						response.end('private-value');
					}
				});

				// A scheduled retry would keep this process alive after the rejection.
				const client = `
					const start = require(process.argv[1])[process.argv[3]];
					start({consulHost: process.argv[2], service: {name: 'api'}}).then(
						result => (result.config || result).stop(),
						error => console.log(error.name, error.message)
					);
				`;
				const {stdout} = await promisify(execFile)(process.execPath,
					['-e', client, require.resolve('../out'), consulHost, method], {timeout : 3000});
				assert.match(stdout, /^ConsultantError .*Consul/);
				if (typeof failure === 'number') {
					assert.match(stdout, new RegExp(`HTTP ${failure}`));
				}
				assert.doesNotMatch(stdout, /private-value/);
				assert.deepEqual(requests, ['/v1/agent/self', '/v1/kv/api/?recurse=true']);
			});
		}
	}

	it('accepts a successful first load with no matching configuration keys', async test => {
		const consulHost = await startConsul(test, (request, response) => {
			if (request.url === '/v1/agent/self') {
				sendJson(response, {Config : {Datacenter : 'test', NodeName : 'node-1'}});
				return;
			}
			sendJson(response, [{Key : 'api/[host=other]broker', Value : encode('ignored')}]);
		});
		const client = await initialize({consulHost, service : {name : 'api', host : 'node-1'}});
		test.after(() => client.config.stop());
		assert.deepEqual(client.config.getProperties(), {});
	});

	for (const [method, status, delayMs] of [[config, 404, 5000], [initialize, 503, 60000]]) {
		it(`keeps the last configuration and retries a ${status} poll after ${method.name}()`, {timeout : 3000}, async test => {
			test.mock.timers.enable({apis : ['setTimeout']});
			let warn;
			const warning = new Promise(resolve => { warn = resolve; });
			test.mock.method(console, 'warn', warn);
			let polls = 0;
			const consulHost = await startConsul(test, (request, response) => {
				if (request.url === '/v1/agent/self') {
					sendJson(response, {Config : {Datacenter : 'test', NodeName : 'node-1'}});
					return;
				}
				polls += 1;
				if (polls === 2) {
					response.writeHead(status);
					response.end('private-value');
					return;
				}
				sendJson(response, [{Key : 'api/broker', Value : encode(polls === 1 ? 'original' : 'recovered')}]);
			});
			const options = {consulHost, service : {name : 'api'}};
			const result = await method(options);
			const configuration = result.config || result;
			test.after(() => configuration.stop());
			test.mock.timers.tick(500);
			const message = await warning;
			assert.match(message, status === 404 ? /cannot be found in Consul/ : /503/);
			assert.doesNotMatch(message, /private-value/);
			assert.deepEqual(configuration.getProperties(), {broker : 'original'});
			const update = new Promise(resolve => configuration.register(resolve));
			test.mock.timers.tick(delayMs);
			assert.deepEqual(await update, {broker : 'recovered'});
		});
	}

	it('keeps the original service identity if the caller reuses its options during startup', async test => {
		const consulHost = await startConsul(test, (request, response) => {
			if (request.url === '/v1/agent/self') {
				sendJson(response, {Config : {Datacenter : 'test', NodeName : 'node-1'}});
				return;
			}
			sendJson(response, request.url === '/v1/kv/api/?recurse=true'
				? [{Key : 'api/[host=original,instance=api-1]broker', Value : encode('expected')}]
				: []);
		});

		const service = {name : 'api', host : 'original', instance : 'api-1'};
		const pending = initialize({consulHost, service});
		Object.assign(service, {name : 'other', host : 'changed', instance : 'other-1'});
		const client = await pending;
		test.after(() => client.config.stop());
		assert.deepEqual(client.identifier, {
			name : 'api', host : 'original', instance : 'api-1', dataCenter : 'test'
		});
		assert.deepEqual(client.config.getProperties(), {broker : 'expected'});
	});

	it('uses the generated identity for configuration updates and later registration', {timeout : 4000}, async test => {
		const requests = [];
		let instance;
		let registrationBody;
		const consulHost = await startConsul(test, (request, response) => {
			requests.push(request.url);
			if (request.url === '/v1/agent/self') {
				sendJson(response, {Config : {Datacenter : 'test', NodeName : 'node-1'}});
			}
			else if (request.url === '/v1/kv/config/api/?recurse=true') {
				sendJson(response, [
					{Key : 'config/api/[host=node-1]broker', Value : encode('initial')},
					{Key : `config/api/[instance=${instance}]broker`, Value : encode('updated')}
				]);
			}
			else if (request.url === '/v1/agent/service/register') {
				let body = '';
				request.on('data', chunk => { body += chunk; });
				request.on('end', () => {
					registrationBody = JSON.parse(body);
					response.end();
				});
			}
			else {
				response.end();
			}
		});

		const client = await initialize({consulHost, prefix : 'config', service : {name : 'api'}});
		test.after(() => client.config.stop());
		instance = client.identifier.instance;
		assert.ok(instance);
		assert.equal(client.identifier.host, 'node-1');
		assert.deepEqual(client.config.getProperties(), {broker : 'initial'});
		assert.deepEqual(requests, ['/v1/agent/self', '/v1/kv/config/api/?recurse=true']);

		const update = await new Promise(resolve => client.config.register(resolve));
		assert.deepEqual(update, {broker : 'updated'});
		const registration = await client.registerService({port : 3000, healthCheckPath : '/_health'});
		assert.deepEqual(registration.identifier, client.identifier);
		assert.deepEqual(registrationBody, {
			Id : instance, Name : 'api', Address : 'node-1', Port : 3000,
			Check : {HTTP : 'http://node-1:3000/_health', Interval : '10s'}
		});
		await registration.deregister();
		assert.equal(requests.filter(url => url === '/v1/agent/self').length, 1);
		assert.equal(requests.at(-1), `/v1/agent/service/deregister/${instance}`);
	});

	it('can stop polling before registration if startup fails', async test => {
		const requests = [];
		const consulHost = await startConsul(test, (request, response) => {
			requests.push(request.url);
			if (request.url === '/v1/agent/self') {
				sendJson(response, {Config : {Datacenter : 'test', NodeName : 'node-1'}});
				return;
			}
			sendJson(response, [
				{Key : 'api/[dc=prod,host=node-2,instance=api-2]broker', Value : encode('override')}
			]);
		});

		const client = await initialize({
			consulHost,
			service : {name : 'api', dataCenter : 'prod', host : 'node-2', instance : 'api-2'}
		});
		test.after(() => client.config.stop());
		assert.deepEqual(client.config.getProperties(), {broker : 'override'});
		await assert.rejects(client.registerService({port : 0}), /not a proper port/);
		client.config.stop();
		await delay(750);
		assert.deepEqual(requests, ['/v1/agent/self', '/v1/kv/api/?recurse=true']);
	});
});

describe('service registration', () => {
	it('registers and deregisters a service with Consul', async test => {
		const requests = [];
		const consulHost = await startConsul(test, (request, response) => {
			if (request.url === '/v1/agent/self') {
				sendJson(response, {Config : {Datacenter : 'test', NodeName : 'localhost'}});
				return;
			}

			let body = '';
			request.on('data', chunk => {
				body += chunk;
			});
			request.on('end', () => {
				requests.push({body, method : request.method, url : request.url});
				response.writeHead(200);
				response.end();
			});
		});

		const registration = await service({
			consulHost,
			healthCheckInterval : 15,
			healthCheckPath : '/health',
			service : {name : 'api', port : 3000, instance : 'api-1'}
		});

		assert.deepEqual(registration.identifier, {
			name : 'api',
			dataCenter : 'test',
			host : 'localhost',
			instance : 'api-1'
		});
		assert.equal(requests[0].method, 'PUT');
		assert.equal(requests[0].url, '/v1/agent/service/register');
		assert.deepEqual(JSON.parse(requests[0].body), {
			Id : 'api-1',
			Name : 'api',
			Address : 'localhost',
			Port : 3000,
			Check : {HTTP : 'http://localhost:3000/health', Interval : '15s'}
		});

		await registration.deregister();
		assert.equal(requests[1].method, 'PUT');
		assert.equal(requests[1].url, '/v1/agent/service/deregister/api-1');
	});
});
