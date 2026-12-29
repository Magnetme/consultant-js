import {resolveConsulHost} from './properties';
import {resolveIdentifier, applyAgentDefaults} from './identifier';
import {configurationPath, loadConfiguration} from './config';
import {registerService} from './service';
import ConsultantError from './consultant-error';

export default async function initialize({service = {}, consulHost, prefix} = {}) {
	consulHost = resolveConsulHost(consulHost);
	const identity = resolveIdentifier(service);
	if (!identity.name) {
		throw new ConsultantError('service.name was not defined');
	}

	const keyPath = configurationPath(identity.name, prefix);
	const identifier = Object.freeze(await applyAgentDefaults(identity, consulHost));
	const config = await loadConfiguration({identifier, consulHost, prefix, keyPath});

	return {
		identifier,
		config,
		registerService(options) {
			return registerService(identifier, consulHost, options);
		}
	};
}
