import { ApiError } from "./http.ts";

export function invalid(field: string, message: string): ApiError {
	return new ApiError(422, "VALIDATION_FAILED", message, { field });
}

export class Input {
	constructor(
		private readonly data: Record<string, unknown>,
		private readonly prefix = "",
	) {}

	string(field: string, valid: (value: string) => boolean, message: string): string {
		const value = this.data[field];
		if (typeof value !== "string" || !valid(value)) throw invalid(this.prefix + field, message);
		return value;
	}

	optionalString(field: string, valid: (value: string) => boolean, message: string): string | undefined {
		return this.data[field] === undefined || this.data[field] === null ? undefined : this.string(field, valid, message);
	}

	boolean(field: string): boolean {
		const value = this.data[field];
		if (typeof value !== "boolean") throw invalid(this.prefix + field, `${field} must be true or false.`);
		return value;
	}

	array(field: string, maximum: number): unknown[] {
		const value = this.data[field];
		if (!Array.isArray(value)) throw invalid(this.prefix + field, `${field} must be a list.`);
		if (value.length > maximum) throw invalid(this.prefix + field, `${field} can contain at most ${maximum} items.`);
		return value;
	}

	object(field: string): Record<string, unknown> {
		const value = this.data[field];
		if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid(this.prefix + field, `${field} must be an object.`);
		return value as Record<string, unknown>;
	}

	optionalObject(field: string): Record<string, unknown> | undefined {
		return this.data[field] === undefined || this.data[field] === null ? undefined : this.object(field);
	}

	has(field: string): boolean {
		return this.data[field] !== undefined && this.data[field] !== null;
	}
}
