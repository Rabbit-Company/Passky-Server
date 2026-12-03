import type { SQL } from "bun";

export type Role = "owner" | "editor" | "viewer";

export interface IdentityRow {
	bundle: string;
	signature: string;
	secrets: string;
	state: string | null;
	stateRevision: number;
}

export interface FolderRow {
	folderId: string;
	owner: string;
	manifest: string;
	revision: number;
	epoch: number;
	name: string;
	createdAt: number;
	updatedAt: number;
}

export interface MemberRow {
	folderId: string;
	username: string;
	role: Role;
	accepted: boolean;
	grant: string | null;
}

export interface ItemRow {
	uid: string;
	item: string;
	revision: number;
	author: string;
	createdAt: number;
	updatedAt: number;
}

export interface MemberChange {
	username: string;
	role: Role;
	grant?: string;
}

export interface FolderUpdate {
	manifest: string;
	revision: number;
	epoch: number;
	name: string;
	members: MemberChange[];
	items?: { uid: string; item: string; revision: number; author: string }[];
}

export type ItemWrite = "saved" | "conflict" | "missing";

class Conflict extends Error {}

const folder = (row: Record<string, unknown>): FolderRow => ({
	folderId: String(row.folder_id),
	owner: String(row.owner),
	manifest: String(row.manifest),
	revision: Number(row.revision),
	epoch: Number(row.epoch),
	name: String(row.name),
	createdAt: Number(row.created_at),
	updatedAt: Number(row.updated_at),
});

const member = (row: Record<string, unknown>): MemberRow => ({
	folderId: String(row.folder_id),
	username: String(row.username),
	role: row.role as Role,
	accepted: Number(row.accepted) === 1,
	grant: row.grant_data === null || row.grant_data === undefined ? null : String(row.grant_data),
});

const item = (row: Record<string, unknown>): ItemRow => ({
	uid: String(row.uid),
	item: String(row.item),
	revision: Number(row.revision),
	author: String(row.author),
	createdAt: Number(row.created_at),
	updatedAt: Number(row.updated_at),
});

export class SharingStore {
	constructor(private readonly client: SQL) {}

	async identity(username: string): Promise<IdentityRow | null> {
		const [row] = await this.client`SELECT bundle, signature, secrets, state, state_revision FROM sharing_identities WHERE username = ${username}`;
		if (!row) return null;

		return { bundle: row.bundle, signature: row.signature, secrets: row.secrets, state: row.state ?? null, stateRevision: Number(row.state_revision) };
	}

	async createIdentity(username: string, bundle: string, signature: string, secrets: string): Promise<boolean> {
		try {
			await this
				.client`INSERT INTO sharing_identities (username, bundle, signature, secrets, state_revision) VALUES (${username}, ${bundle}, ${signature}, ${secrets}, 0)`;
			return true;
		} catch {
			if (await this.identity(username)) return false;
			throw new Error("identity could not be saved");
		}
	}

	async saveState(username: string, state: string, revision: number): Promise<boolean> {
		const result = await this
			.client`UPDATE sharing_identities SET state = ${state}, state_revision = ${revision} WHERE username = ${username} AND state_revision < ${revision}`;
		return result.count === 1;
	}

	async deleteIdentity(username: string): Promise<void> {
		await this.client.begin(async (transaction) => {
			await this.removeUser(transaction, username);
		});
	}

	async removeUser(transaction: SQL, username: string): Promise<void> {
		const owned = await transaction`SELECT folder_id FROM shared_folders WHERE owner = ${username}`;
		for (const row of owned) {
			await transaction`DELETE FROM shared_items WHERE folder_id = ${row.folder_id}`;
			await transaction`DELETE FROM folder_members WHERE folder_id = ${row.folder_id}`;
			await transaction`DELETE FROM shared_folders WHERE folder_id = ${row.folder_id}`;
		}
		await transaction`DELETE FROM folder_members WHERE username = ${username}`;
		await transaction`DELETE FROM sharing_identities WHERE username = ${username}`;
	}

	/**
	 * Removes everything from sharing version 1, which signed with Ed25519 alone. Version 2 does not trust those
	 * signatures, so version 1 identities, their folders and memberships are deleted and people set up sharing again.
	 */
	async removeLegacy(): Promise<void> {
		const legacyIdentity = '{"version":1,%';
		const legacyFolder = '{"manifest":{"version":1,%';

		await this.client.begin(async (transaction) => {
			const folders = await transaction`SELECT folder_id FROM shared_folders WHERE manifest LIKE ${legacyFolder}`;
			for (const row of folders) {
				await transaction`DELETE FROM shared_items WHERE folder_id = ${row.folder_id}`;
				await transaction`DELETE FROM folder_members WHERE folder_id = ${row.folder_id}`;
				await transaction`DELETE FROM shared_folders WHERE folder_id = ${row.folder_id}`;
			}

			const identities = await transaction`SELECT username FROM sharing_identities WHERE bundle LIKE ${legacyIdentity}`;
			for (const row of identities) await this.removeUser(transaction, row.username);
		});
	}

	async ownedFolderCount(owner: string): Promise<number> {
		const [row] = await this.client`SELECT COUNT(*) AS amount FROM shared_folders WHERE owner = ${owner}`;
		return Number(row?.amount ?? 0);
	}

	async ownedItemCount(owner: string): Promise<number> {
		const [row] = await this.client`SELECT COUNT(*) AS amount FROM shared_items i JOIN shared_folders f ON f.folder_id = i.folder_id WHERE f.owner = ${owner}`;
		return Number(row?.amount ?? 0);
	}

	async createFolder(created: FolderRow, members: MemberChange[]): Promise<boolean> {
		try {
			await this.client.begin(async (transaction) => {
				await transaction`
          INSERT INTO shared_folders (folder_id, owner, manifest, revision, epoch, name, created_at, updated_at)
          VALUES (${created.folderId}, ${created.owner}, ${created.manifest}, ${created.revision}, ${created.epoch}, ${created.name}, ${created.createdAt}, ${created.updatedAt})
        `;
				for (const change of members) {
					const accepted = change.username === created.owner ? 1 : 0;
					await transaction`INSERT INTO folder_members (folder_id, username, role, accepted, grant_data) VALUES (${created.folderId}, ${change.username}, ${change.role}, ${accepted}, ${change.grant ?? null})`;
				}
			});
			return true;
		} catch {
			if (await this.folder(created.folderId)) return false;
			throw new Error("folder could not be saved");
		}
	}

	async folder(folderId: string): Promise<FolderRow | null> {
		const [row] = await this.client`SELECT * FROM shared_folders WHERE folder_id = ${folderId}`;
		return row ? folder(row) : null;
	}

	async member(folderId: string, username: string): Promise<MemberRow | null> {
		const [row] = await this.client`SELECT * FROM folder_members WHERE folder_id = ${folderId} AND username = ${username}`;
		return row ? member(row) : null;
	}

	async members(folderId: string): Promise<MemberRow[]> {
		return (await this.client`SELECT * FROM folder_members WHERE folder_id = ${folderId} ORDER BY username`).map(member);
	}

	async foldersOf(username: string): Promise<{ folder: FolderRow; membership: MemberRow }[]> {
		const rows = await this.client`
      SELECT f.*, m.username, m.role, m.accepted, m.grant_data
      FROM folder_members m JOIN shared_folders f ON f.folder_id = m.folder_id
      WHERE m.username = ${username}
      ORDER BY f.created_at
    `;
		return rows.map((row: Record<string, unknown>) => ({ folder: folder(row), membership: member(row) }));
	}

	async updateFolder(folderId: string, expectedRevision: number, update: FolderUpdate): Promise<boolean> {
		try {
			await this.client.begin(async (transaction) => {
				const result = await transaction`
          UPDATE shared_folders SET manifest = ${update.manifest}, revision = ${update.revision}, epoch = ${update.epoch}, name = ${update.name}, updated_at = ${Date.now()}
          WHERE folder_id = ${folderId} AND revision = ${expectedRevision}
        `;
				if (result.count !== 1) throw new Conflict();

				const current = new Map<string, MemberRow>(
					(await transaction`SELECT * FROM folder_members WHERE folder_id = ${folderId}`).map((row: Record<string, unknown>) => [
						String(row.username),
						member(row),
					]),
				);
				const staying = new Set(update.members.map((change) => change.username));

				for (const username of current.keys()) {
					if (!staying.has(username)) await transaction`DELETE FROM folder_members WHERE folder_id = ${folderId} AND username = ${username}`;
				}
				for (const change of update.members) {
					if (current.has(change.username)) {
						if (change.grant !== undefined)
							await transaction`UPDATE folder_members SET role = ${change.role}, grant_data = ${change.grant} WHERE folder_id = ${folderId} AND username = ${change.username}`;
						else await transaction`UPDATE folder_members SET role = ${change.role} WHERE folder_id = ${folderId} AND username = ${change.username}`;
					} else {
						await transaction`INSERT INTO folder_members (folder_id, username, role, accepted, grant_data) VALUES (${folderId}, ${change.username}, ${change.role}, 0, ${change.grant ?? null})`;
					}
				}

				if (update.items) {
					const stored = (await transaction`SELECT uid FROM shared_items WHERE folder_id = ${folderId}`).map((row: Record<string, unknown>) => String(row.uid));
					const submitted = new Set(update.items.map((entry) => entry.uid));
					if (stored.length !== submitted.size || stored.some((uid: string) => !submitted.has(uid))) throw new Conflict();

					for (const entry of update.items) {
						await transaction`UPDATE shared_items SET item = ${entry.item}, revision = ${entry.revision}, author = ${entry.author}, updated_at = ${Date.now()} WHERE folder_id = ${folderId} AND uid = ${entry.uid}`;
					}
				}
			});
			return true;
		} catch (error) {
			if (error instanceof Conflict) return false;
			throw error;
		}
	}

	async deleteFolder(folderId: string): Promise<void> {
		await this.client.begin(async (transaction) => {
			await transaction`DELETE FROM shared_items WHERE folder_id = ${folderId}`;
			await transaction`DELETE FROM folder_members WHERE folder_id = ${folderId}`;
			await transaction`DELETE FROM shared_folders WHERE folder_id = ${folderId}`;
		});
	}

	async accept(folderId: string, username: string): Promise<void> {
		await this.client`UPDATE folder_members SET accepted = 1 WHERE folder_id = ${folderId} AND username = ${username}`;
	}

	async leave(folderId: string, username: string): Promise<void> {
		await this.client`DELETE FROM folder_members WHERE folder_id = ${folderId} AND username = ${username}`;
	}

	async items(folderId: string): Promise<ItemRow[]> {
		return (await this.client`SELECT * FROM shared_items WHERE folder_id = ${folderId} ORDER BY created_at`).map(item);
	}

	async item(folderId: string, uid: string): Promise<ItemRow | null> {
		const [row] = await this.client`SELECT * FROM shared_items WHERE folder_id = ${folderId} AND uid = ${uid}`;
		return row ? item(row) : null;
	}

	async insertItem(folderId: string, epoch: number, entry: { uid: string; item: string; author: string }): Promise<boolean> {
		try {
			return await this.client.begin(async (transaction) => {
				const [current] = await transaction`SELECT epoch FROM shared_folders WHERE folder_id = ${folderId}`;
				if (!current || Number(current.epoch) !== epoch) return false;

				const now = Date.now();
				await transaction`INSERT INTO shared_items (folder_id, uid, item, revision, author, created_at, updated_at) VALUES (${folderId}, ${entry.uid}, ${entry.item}, 1, ${entry.author}, ${now}, ${now})`;
				return true;
			});
		} catch {
			return false;
		}
	}

	async updateItem(folderId: string, epoch: number, entry: { uid: string; item: string; revision: number; author: string }): Promise<ItemWrite> {
		return this.client.begin(async (transaction) => {
			const [current] = await transaction`SELECT epoch FROM shared_folders WHERE folder_id = ${folderId}`;
			if (!current || Number(current.epoch) !== epoch) return "conflict";

			const result = await transaction`
        UPDATE shared_items SET item = ${entry.item}, revision = ${entry.revision}, author = ${entry.author}, updated_at = ${Date.now()}
        WHERE folder_id = ${folderId} AND uid = ${entry.uid} AND revision = ${entry.revision - 1}
      `;
			if (result.count === 1) return "saved";

			const [exists] = await transaction`SELECT uid FROM shared_items WHERE folder_id = ${folderId} AND uid = ${entry.uid}`;
			return exists ? "conflict" : "missing";
		});
	}

	async deleteItem(folderId: string, uid: string): Promise<boolean> {
		const result = await this.client`DELETE FROM shared_items WHERE folder_id = ${folderId} AND uid = ${uid}`;
		return result.count === 1;
	}
}
