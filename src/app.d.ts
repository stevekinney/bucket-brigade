declare global {
	const __APP_BASE__: '' | `/${string}`;

	namespace App {
		interface Locals {
			email: string;
		}
	}
}

export {};
