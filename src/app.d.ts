declare global {
	const __APP_BASE__: '' | `/${string}`;

	namespace App {
		interface Locals {
			/** The Access user's email, or `service-token:<client ID>`. */
			identity: string;
		}
	}
}

export {};
