import { join } from "node:path";

type Tone = "good" | "bad" | "mixed" | "plain";
type Cell = [text: string, tone: Tone];

const managers = ["Passky", "Bitwarden", "Proton Pass", "NordPass", "Dashlane", "1Password", "LastPass"];

const yes: Cell = ["Yes", "good"];
const no: Cell = ["No", "bad"];
const unverified: Cell = ["Unverified", "plain"];
const price = (text: string): Cell => [text, "plain"];

type Row = [label: string, cells: Cell[]];

const groups: [title: string, rows: Row[]][] = [
	[
		"Price",
		[
			["Premium price", [price("€2.00/mo"), price("€1.53/mo"), price("€2.99/mo"), price("€2.99/mo"), price("€3.93/mo"), price("€3.65/mo"), price("€2.90/mo")]],
			[
				"Free plan",
				[
					["100 passwords", "mixed"],
					["Unlimited", "good"],
					["Unlimited", "good"],
					["1 active device", "mixed"],
					["None", "bad"],
					["None", "bad"],
					["1 device type", "mixed"],
				],
			],
		],
	],
	[
		"Openness",
		[
			["Open source", [yes, yes, yes, no, ["Partial¹", "mixed"], no, no]],
			["Self-hosting", [yes, ["Paid features\nneed a license", "mixed"], no, no, no, no, no]],
		],
	],
	[
		"Features",
		[
			["Linux app", [yes, yes, yes, yes, no, yes, no]],
			["Passkeys", [yes, yes, yes, yes, yes, yes, yes]],
			["SSO reminders", [yes, ["Requested¹¹", "mixed"], unverified, ["Unverified¹³", "plain"], ["Unverified¹⁴", "plain"], ["Yes¹²", "good"], ["No¹⁵", "bad"]]],
			["Authenticator codes", [yes, ["Premium", "mixed"], ["Premium", "mixed"], ["Premium", "mixed"], yes, yes, ["No²", "bad"]]],
			["Security keys for 2FA", [yes, yes, yes, yes, ["No³", "bad"], yes, ["Premium", "mixed"]]],
			["IP-bound sessions", [["Yes¹⁶", "good"], ["No¹⁷", "bad"], ["No²⁴", "bad"], unverified, unverified, ["No²⁵", "bad"], unverified]],
			["Device-bound sessions", [["Yes¹⁸", "good"], ["No¹⁷", "bad"], unverified, unverified, unverified, unverified, unverified]],
			["SSH agent", [yes, yes, ["Premium", "mixed"], no, no, yes, no]],
			["Post-quantum SSH keys", [["Yes⁴", "good"], no, no, no, no, no, no]],
			["PGP key generation", [["Yes⁵", "good"], no, no, no, no, no, no]],
		],
	],
	[
		"Encryption",
		[
			[
				"Vault encryption",
				[
					["XChaCha20-\nPoly1305", "good"],
					["AES-256⁶", "mixed"],
					["AES-256-GCM", "mixed"],
					["XChaCha20", "good"],
					["AES-256", "mixed"],
					["AES-256-GCM", "mixed"],
					["AES-256", "mixed"],
				],
			],
			[
				"Key derivation",
				[
					["Argon2id", "good"],
					["PBKDF2 or\nArgon2id", "mixed"],
					["bcrypt", "mixed"],
					["Argon2id", "good"],
					["Argon2d", "good"],
					["PBKDF2⁷", "mixed"],
					["PBKDF2", "bad"],
				],
			],
			["Vault tamper detection", [["Yes¹⁹", "good"], ["No²⁰", "bad"], unverified, unverified, ["No²⁰", "bad"], unverified, ["No²⁰", "bad"]]],
		],
	],
	[
		"Sharing",
		[
			["Password sharing", [yes, yes, yes, yes, yes, yes, yes]],
			["Sharing on free plan", [yes, ["1 person", "mixed"], ["2 people²²", "mixed"], no, no, no, ["One-to-one", "mixed"]]],
			[
				"Sharing encryption",
				[
					["X25519 +\nML-KEM-768⁸", "good"],
					["RSA-2048", "mixed"],
					["X25519", "mixed"],
					["X25519", "mixed"],
					["RSA-2048", "mixed"],
					["RSA-2048", "mixed"],
					["RSA-2048", "mixed"],
				],
			],
			[
				"Contact verification",
				[
					["Code or QR", "good"],
					["Organizations⁹", "mixed"],
					["No²³", "bad"],
					["Premium,\ndesktop only", "mixed"],
					["No²¹", "bad"],
					["Trust log¹⁰", "mixed"],
					["No²¹", "bad"],
				],
			],
		],
	],
];

const rows = groups.flatMap(([, rows]) => rows);

const notes = [
	"Personal plans, price per month with yearly billing, without first-year discounts, in EUR as listed for EU visitors.",
	"Bitwarden bills only in USD, so its $1.65 is converted at the ECB rate of 4 December 2026. Checked December 2026.",
	"Unverified means public evidence did not establish current support or absence.",
	"¹ Dashlane publishes the source of its mobile apps under a non-commercial licence.",
	"² LastPass keeps 2FA codes in the vault only on its Teams and Business plans.",
	"³ Dashlane uses security keys only for passwordless sign-in, not as a second factor.",
	"⁴ ML-DSA-44 + Ed25519. Bitwarden and 1Password create Ed25519 or RSA SSH keys, Proton Pass only on mobile.",
	"⁵ Including post-quantum ML-DSA-87 + Ed448 keys (OpenPGP v6, RFC 9580).",
	"⁶ Bitwarden accounts created from November 2026 use a newer encryption scheme.",
	"⁷ 1Password adds a random 128-bit Secret Key to the master password.",
	"⁸ ML-KEM-768 keeps shared passwords safe against future quantum computers, which could break RSA and X25519.",
	"⁹ Bitwarden asks to compare fingerprint phrases when people are added to an organization.",
	"¹⁰ 1Password checks keys against its Account Trust Log instead of a code people compare.",
	"¹¹ Bitwarden's social login reminder remains a community feature request as of November 2026.",
	"¹² 1Password saves the provider used to sign in to a website.",
	"¹³ A NordPass user reported no automatic social sign-in save prompt in March 2026.",
	"¹⁴ A Dashlane subreddit reply put this feature on a to-do list in April 2024. Current support is unverified.",
	"¹⁵ LastPass Support says it cannot store sign-in details for third-party provider logins.",
	"¹⁶ New Passky REST tokens require the sign-in IP. Other managers were not verified unless noted.",
	"¹⁷ Bitwarden's server validates bearer JWTs without checking the sign-in IP or a device key. Self-hosted servers run this code.",
	"¹⁸ X448 + ML-KEM-1024 key exchange, then an HMAC-SHA-512 proof on every request. A copied token is refused.",
	"¹⁹ An encrypted item index lets each device notice a server that hides, adds, changes or rolls back items.",
	"²⁰ A 2026 ETH Zurich study showed a malicious server could change or swap items unnoticed. Dashlane accepts this risk.",
	"²¹ ETH Zurich study: a malicious server can swap the key used for sharing. Dashlane plans no fix, LastPass plans one.",
	"²² Proton Pass Free shares whole vaults with up to 2 people, not single items.",
	"²³ Proton's Key Transparency checks keys only in Proton Mail, as a beta.",
	"²⁴ A user reported that Proton Pass stays signed in and saves new items after a VPN changes the IP.",
	"²⁵ A user reported that 1Password does not ask to sign in again when they connect to or leave a VPN.",
];

const themes = {
	light: {
		background: "#ffffff",
		header: "#f6f8fa",
		border: "#d0d7de",
		highlight: "#ddf4ff",
		highlightBorder: "#54aeff",
		text: "#1f2328",
		muted: "#59636e",
		good: "#1a7f37",
		bad: "#cf222e",
		mixed: "#9a6700",
	},
	dark: {
		background: "#0d1117",
		header: "#151b23",
		border: "#30363d",
		highlight: "#0f2847",
		highlightBorder: "#1f6feb",
		text: "#e6edf3",
		muted: "#9198a1",
		good: "#3fb950",
		bad: "#f85149",
		mixed: "#d29922",
	},
};

const labelWidth = 262;
const columnWidth = 148;
const headerHeight = 60;
const rowHeight = 50;
const groupHeight = 34;
const margin = 10;
const width = margin * 2 + labelWidth + columnWidth * managers.length;
const tableHeight = headerHeight + rowHeight * rows.length + groupHeight * groups.length;
const height = margin + tableHeight + 22 + notes.length * 22;

function escape(text: string): string {
	return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function flat(text: string): string {
	return text.replace("-\n", "-").replace("\n", " ");
}

function center(column: number): number {
	return margin + labelWidth + columnWidth * column + columnWidth / 2;
}

function cell(text: string, x: number, middle: number, color: string): string {
	const lines = text.split("\n");
	const size = lines.length > 1 ? 15 : 17;
	const first = middle + 6 - ((lines.length - 1) * (size + 2)) / 2;
	const spans = lines.map((line, index) => `<tspan x="${x}" y="${first + index * (size + 2)}">${escape(line)}</tspan>`).join("");

	return `<text text-anchor="middle" font-size="${size}" font-weight="600" fill="${color}">${spans}</text>`;
}

function render(theme: (typeof themes)[keyof typeof themes]): string {
	const description = rows.map(([label, cells]) => `${label}: ${cells.map(([text], index) => `${managers[index]} ${flat(text)}`).join(", ")}.`).join(" ");
	const parts = [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title description" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif">`,
		`<title id="title">Passky compared with other password managers</title>`,
		`<desc id="description">${escape(description)}</desc>`,
		`<rect x="${margin}" y="${margin}" width="${width - margin * 2}" height="${tableHeight}" rx="12" fill="${theme.background}" stroke="${theme.border}"/>`,
		`<path d="M${margin + 12} ${margin}H${width - margin - 12}a12 12 0 0 1 12 12V${margin + headerHeight}H${margin}V${margin + 12}a12 12 0 0 1 12-12Z" fill="${theme.header}"/>`,
		`<rect x="${margin + labelWidth}" y="${margin}" width="${columnWidth}" height="${tableHeight}" fill="${theme.highlight}"/>`,
	];

	managers.forEach((name, index) =>
		parts.push(
			`<text x="${center(index)}" y="${margin + 36}" text-anchor="middle" font-size="20" font-weight="700" fill="${theme.text}">${escape(name)}</text>`,
		),
	);

	let top = margin + headerHeight;
	const boxes: [top: number, height: number][] = [[margin, headerHeight]];
	for (const [title, rows] of groups) {
		parts.push(
			`<rect x="${margin}" y="${top}" width="${width - margin * 2}" height="${groupHeight}" fill="${theme.header}"/>`,
			`<line x1="${margin}" y1="${top}" x2="${width - margin}" y2="${top}" stroke="${theme.border}"/>`,
			`<text x="${margin + 18}" y="${top + 22}" font-size="13" font-weight="700" letter-spacing="1.2" fill="${theme.muted}">${escape(title.toUpperCase())}</text>`,
		);
		top += groupHeight;
		boxes.push([top, rowHeight * rows.length]);

		for (const [label, cells] of rows) {
			const middle = top + rowHeight / 2;
			parts.push(`<line x1="${margin}" y1="${top}" x2="${width - margin}" y2="${top}" stroke="${theme.border}"/>`);
			parts.push(`<text x="${margin + 18}" y="${middle + 6}" font-size="17" font-weight="600" fill="${theme.text}">${escape(label)}</text>`);
			cells.forEach(([text, tone], column) => parts.push(cell(text, center(column), middle, tone === "plain" ? theme.text : theme[tone])));
			top += rowHeight;
		}
	}

	parts.push(
		...boxes.map(
			([top, height]) =>
				`<rect x="${margin + labelWidth}" y="${top}" width="${columnWidth}" height="${height}" fill="none" stroke="${theme.highlightBorder}" stroke-width="2"/>`,
		),
	);
	notes.forEach((note, index) =>
		parts.push(`<text x="${margin + 4}" y="${margin + tableHeight + 26 + index * 22}" font-size="14" fill="${theme.muted}">${escape(note)}</text>`),
	);
	parts.push("</svg>");

	return `${parts.join("\n")}\n`;
}

function markdown(): string {
	const header = `| Feature | ${managers.join(" | ")} |`;
	const divider = `| --- | ${managers.map(() => ":---:").join(" | ")} |`;
	const body = groups.flatMap(([title, rows]) => [
		`| **${title}** | ${managers.map(() => "").join(" | ")} |`,
		...rows.map(([label, cells]) => `| ${label} | ${cells.map(([text]) => flat(text)).join(" | ")} |`),
	]);

	return [header, divider, ...body].join("\n");
}

const folder = join(import.meta.dir, "..", "docs", "images");
for (const [name, theme] of Object.entries(themes)) await Bun.write(join(folder, `comparison-${name}.svg`), render(theme));

console.log(markdown());
