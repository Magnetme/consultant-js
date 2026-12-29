declare module "@magnet.me/consultant" {

    type Properties = Record<string, string>;

	interface ServiceIdentifier {
		name: string;
		dataCenter: string;
		host: string;
		instance: string;
	}

	interface ServiceArguments {
		service: { name: string, port: number };
		healthCheckPath: string;
		healthCheckInterval?: number;
		consulHost?: string;
		prefix?: string;
	}

	interface Service {
		identifier: ServiceIdentifier;
		deregister: () => Promise<void>;
	}

	interface InitializeArguments {
		consulHost?: string;
		service?: Partial<ServiceIdentifier>;
		prefix?: string;
	}

	interface ConfigArguments extends InitializeArguments {
		service: ServiceIdentifier;
	}

	interface Config {
		getProperties(): Properties;
		register(callback: (properties: Properties) => void): void;
		deregister(callback: (properties: Properties) => void): void;
		stop(): void;
	}

	interface RegistrationOptions {
		port: number;
		healthCheckPath?: string;
		healthCheckInterval?: number;
	}

	interface Consultant {
		identifier: Readonly<ServiceIdentifier>;
		config: Config;
		registerService(options: RegistrationOptions): Promise<{
			identifier: Readonly<ServiceIdentifier>;
			deregister: Service['deregister'];
		}>;
	}

	function initialize(args?: InitializeArguments): Promise<Consultant>;
	function service(args: ServiceArguments): Promise<Service>;
	function config(args: ConfigArguments): Promise<Config>;
}
