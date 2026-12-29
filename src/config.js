import fetch from 'node-fetch';
import props, {resolveConsulHost} from './properties';
import {resolveIdentifier, applyAgentDefaults} from './identifier';
import ConsultantError from './consultant-error';
import {parseKey, keyApplies} from './key-parser';
import atob from 'atob';
import encodePathSegment from './path-segment';

const pollInterval = 500;

class ConfigurationError extends ConsultantError {
	constructor(reason = 'request or configuration processing failed', status) {
		super(`Error retrieving data from Consul: ${reason}`);
		this.status = status;
	}
}

// Define data properties so a Consul key never invokes an inherited setter.
function copyProperties(target, source) {
	Object.keys(source).forEach(key => {
		Object.defineProperty(target, key, {
			value : source[key],
			writable : true,
			enumerable : true,
			configurable : true
		});
	});
	return target;
}

/**
 * Parses the fetched config from Consul and converts it to a proper object.
 * @param body {Array} - The response body
 * @param prefix {string} - The prefix to extract from the key path
 * @param service {Object} - The service identifier to match key specifiers against
 * @return {Object} A properties object containing all valid properties as specified in the body
 */
function parseBody(body, prefix, service) {
	return body.map(kvPair => {
		return {key : parseKey(kvPair.Key, prefix), value : kvPair.Value};
	})
		.filter(kvPair => kvPair.key.key && keyApplies(kvPair.key, service))
		.map(kvPair => {
			return {[kvPair.key.key] : kvPair.value === null ? '' : atob(kvPair.value)};
		})
		.reduce((properties, kvPair) => copyProperties(properties, kvPair), {});
}

const updateConfig = (properties, newConfig, callbacks) => {
	const updates = Object.keys(newConfig).filter(key => properties[key] !== newConfig[key]);

	copyProperties(properties, newConfig);

	const deletes = Object.keys(properties).filter(key => !Object.prototype.hasOwnProperty.call(newConfig, key));
	deletes.forEach(key => delete properties[key]);

	if (updates.length > 0 || deletes.length > 0) {
		callbacks.forEach(callback => callback(copyProperties({}, properties)));
	}
};

export function configurationPath(name, prefix) {
	const prefixUri = prefix ? `${prefix.split('/').map(encodePathSegment).join('/')}/` : '';
	return `${prefixUri}${encodePathSegment(name)}`;
}

export default async function config({consulHost, service, prefix}) {
	consulHost = resolveConsulHost(consulHost);
	// Reject invalid paths before contacting the agent.
	const identity = resolveIdentifier(service);
	const keyPath = configurationPath(identity.name, prefix);
	const identifier = await applyAgentDefaults(identity, consulHost);
	return loadConfiguration({identifier, consulHost, prefix, keyPath});
}

export async function loadConfiguration({identifier, consulHost, prefix, keyPath}) {
	const callbacks = new Set();
	let consulIndex;
	let shutdown = false;

	async function readProperties() {
		let uri = `${consulHost}/v1/kv/${keyPath}/?recurse=true`;
		if (consulIndex) {
			uri += `&index=${consulIndex}`;
		}

		let response;
		try {
			response = await fetch(uri, {
				headers : {
					'accept' : 'application/json',
					'content-type' : 'application/json',
					'user-agent' : props.userAgent
				}
			});
			consulIndex = response.headers['x-consul-index'];
			if (response.status === 200) {
				return parseBody(await response.json(), prefix, identifier);
			}
		}
		catch (error) {
			// Fetch and parsing errors can contain credentials or configuration values.
			throw new ConfigurationError(error.type === 'invalid-json' ? 'invalid JSON' : undefined);
		}

		response.body.resume();
		throw new ConfigurationError(`HTTP ${response.status}`, response.status);
	}

	async function poll() {
		let delay = pollInterval;
		try {
			const properties = await readProperties();
			if (!shutdown) {
				updateConfig(liveProperties, properties, callbacks);
			}
		}
		catch (error) {
			// A subscriber can throw an error containing configuration values.
			const failure = error instanceof ConfigurationError ? error : new ConfigurationError();
			delay = failure.status && failure.status !== 404 ? 60000 : 5000;
			if (failure.status === 404) {
				const prefixText = prefix ? ` with prefix '${prefix}'` : '';
				console.warn(`'${identifier.name}'${prefixText} cannot be found in Consul`);
			}
			else {
				console.warn(failure.message);
			}
		}
		if (!shutdown) {
			timeoutId = setTimeout(poll, delay);
		}
	}

	const liveProperties = await readProperties();
	let timeoutId = setTimeout(poll, pollInterval);

	return {
		getProperties() {
			return copyProperties({}, liveProperties);
		},
		register(callback) {
			callbacks.add(callback);
		},
		deregister(callback) {
			callbacks.delete(callback);
		},
		stop() {
			shutdown = true;
			clearTimeout(timeoutId);
		}
	};
}
