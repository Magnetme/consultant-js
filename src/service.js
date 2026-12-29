import fetch from 'node-fetch';
import ConsultantError from './consultant-error';
import properties, {resolveConsulHost} from './properties';
import loadIdentifier from './identifier';
import encodePathSegment from './path-segment';

const deregister = async (host, instance) => {
	const uri = `${host}/v1/agent/service/deregister/${encodePathSegment(instance.instance)}`;
	const opts = {
		method : 'PUT',
		headers : {
			'user-agent' : properties.userAgent
		}
	};

	let response;
	try {
		response = await fetch(uri, opts);
	}
	catch (e) {
		throw new ConsultantError(`Could not deregister from Consul: ${e}`);
	}
	if (!response.ok) {
		throw new ConsultantError(`Could not deregister from Consul (status ${response.status})`);
	}
};

function validatePort(port) {
	const portNumber = Number(port);
	if (!(portNumber > 0 && portNumber < 65536)) {
		throw new ConsultantError(`service.port=${port} is not a proper port`);
	}
}

export default async function register({service, healthCheckPath, healthCheckInterval, consulHost}) {
	consulHost = resolveConsulHost(consulHost);
	const {port} = service;

	validatePort(port);
	if (!service.name) {
		throw new ConsultantError('service.name was not defined');
	}

	const identifier = await loadIdentifier(service, consulHost);
	return sendRegistration(identifier, consulHost, {port, healthCheckPath, healthCheckInterval});
}

export async function registerService(identifier, consulHost, options) {
	validatePort(options.port);
	return sendRegistration(identifier, consulHost, options);
}

async function sendRegistration(identifier, consulHost, {port, healthCheckPath, healthCheckInterval = 10}) {
	const body = {
		Id : identifier.instance,
		Name : identifier.name,
		Address : identifier.host,
		Port : port,
	};

	if (healthCheckPath && healthCheckInterval > 0) {
		Object.assign(body, {
			Check : {
				HTTP : `http://${identifier.host}:${port}${healthCheckPath}`,
				Interval : `${healthCheckInterval}s`
			}
		});
	}

	const url = `${consulHost}/v1/agent/service/register`;
	const opts = {
		method : 'PUT',
		headers : {
			'accept' : 'application/json',
			'content-type' : 'application/json',
			'user-agent' : properties.userAgent
		},
		body : JSON.stringify(body)
	};

	let response;
	try {
		response = await fetch(url, opts);
	}
	catch (e) {
		throw new ConsultantError('Could not register service with Consul', e);
	}
	if (!response.ok) {
		throw new ConsultantError(`Could not register service with Consul (status ${response.status})`);
	}

	return {
		identifier,
		deregister : () => deregister(consulHost, identifier)
	};
}
