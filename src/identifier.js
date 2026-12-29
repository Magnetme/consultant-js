import fetchAgent from './agent';
import { randomUUID } from 'crypto';

export function resolveIdentifier(service) {
	return {
		name : service.name || process.env.SERVICE_NAME,
		dataCenter : service.dataCenter || process.env.SERVICE_DC,
		host : service.host || process.env.SERVICE_HOST,
		instance : service.instance || process.env.SERVICE_INSTANCE || randomUUID()
	};
}

export async function applyAgentDefaults(identifier, consulHost) {
	const agent = await fetchAgent(consulHost);
	return {
		name : identifier.name,
		dataCenter : identifier.dataCenter || agent.Config.Datacenter,
		host : identifier.host || agent.Config.NodeName,
		instance : identifier.instance
	};
}

export default async function loadIdentifier(service, consulHost) {
	return applyAgentDefaults(resolveIdentifier(service), consulHost);
}
