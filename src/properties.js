const properties = {
	userAgent: 'consultant-js',
	defaultHost: 'http://localhost:8500'
};

export function resolveConsulHost(consulHost) {
	return consulHost || process.env.CONSUL_HOST || properties.defaultHost;
}

export default properties;
