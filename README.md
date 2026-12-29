[![Magnet.me Logo](https://cdn.magnet.me/images/logo-2015-full.svg)](https://magnet.me "Discover the best companies, jobs and internships at Magnet.me")

# Consultant
###### Fetches your service's configuration from Consul, and subscribes to any changes.

## Install

```js
npm install @magnet.me/consultant
```

## What's Consultant?
Consultant is a Node library which allows your service to retrieve its configuration from Consul's Key/Value store as well as registering services. In addition to this, Consultant subscribes to any changes relevant to your service.

## How to use Consultant?
Use `initialize()` when you need configuration before your service is ready to receive traffic. You can also use `service()` to register immediately or `config()` to load and watch configuration independently.

### Register once the server is listening
`initialize()` resolves the service identity once and waits for the first configuration poll. It doesn't register anything with Consul. The same host and instance ID are used to match configuration keys and register the service, even when Consultant generates the ID.

Both `initialize()` and `config()` wait for the first configuration load to succeed before starting the polling timer. They reject if the request fails, the configuration path is missing or the response can't be parsed. A successful response with no matching keys is valid. If a later poll fails, Consultant keeps the last known configuration and retries.

```javascript
import {once} from 'node:events';
import {initialize} from '@magnet.me/consultant';

const {identifier, config, registerService} = await initialize({
    service: {name: 'email-templater-v4'},
    prefix: 'config'
});

let registration;
try {
    await startKafkaLogging(identifier, config.getProperties());
    await loadTranslations();
    server.listen(9094);
    await once(server, 'listening');
    registration = await registerService({
        port: server.address().port,
        healthCheckPath: '/_health'
    });
    await waitForShutdown();
} finally {
    config.stop();
    await registration?.deregister();
}
```

Call `config.stop()` even if startup fails before registration. After registration, `deregister()` removes the service and its health check. The application handles its own server and logging cleanup.

The health check runs every 10 seconds by default. Set `healthCheckInterval` in seconds to change it, or omit `healthCheckPath` to skip the check.

### Service identity
Set `service.name` and optionally `service.dataCenter`, `service.host` and `service.instance`. Explicit values take precedence over environment variables. With `initialize()`, you can omit `service` if you set `SERVICE_NAME`.

| Environment variable | Corresponds to | Required |
|:---------------------|:---------------|:---------|
| SERVICE_NAME  | Name of the service | Yes |
| SERVICE_DC    | Name of the datacenter where the service is running | No |
| SERVICE_HOST  | The name of the host where this service is running on | No |
| SERVICE_INSTANCE | The name of this particular instance of the service | No |

### Specifying an alternative Consul address
Consultant defaults Consul's REST API address to `http://localhost:8500`. If you wish to specify an alternative address to Consul's REST API, you can do so by setting the `consulHost` field.

Or alternatively you can also define the this through an environment variable:

| Environment variable | Corresponds to |
|:---------------------|:---------------|
| CONSUL_HOST  | Address of Consul's REST API |

## Listening for config updates
`config` returns a promise which when resolved contains an object that allows consumers to register to updates in their configuration. This approach allows consumers to directly fetch the configuration, or subscribe to any changes made. For example:
```javascript
import {config} from '@magnet.me/consultant';

const {register, getProperties} = await config({service:{name:'test-server'}});

console.log(getProperties());

register(properties => console.log(properties));
```
