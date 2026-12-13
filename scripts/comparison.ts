import { join } from "node:path";

// The website builds its Compare page from this data too: scripts/compare.ts in Passky-Main-Website.

export type Tone = "good" | "bad" | "mixed" | "plain";
/** The third value is the key of a note. Numbers come from the order in which the table uses the notes. */
export type Cell = [text: string, tone: Tone, note?: NoteKey];

export const managers = ["Passky", "Bitwarden", "Proton Pass", "NordPass", "Dashlane", "1Password", "LastPass"];

// Comparative advertising has to be objective and provable, so statements about the other products follow these rules:
// - "No" and any limit need an official source of that company (or its public source code), linked in a note where it is not obvious.
// - "Not found" is used when the public documentation of the company does not mention the feature.
// - "Unverified" is used when sources disagree or only users reported it.
// - Where a company is based has no color, because a country is not better or worse than another. Where data is stored has one.
// - Encryption colors follow a published property of the algorithm, named in a note with a source: random nonces without a practical
//   limit, a memory-hard function, protection against quantum computers. The others are yellow and never red, because they are secure.

/** Markdown with links, used in the README and on the website. The images show the text without links. */
const noteTexts = {
	nordpassFree:
		"NordPass's [support page](https://support.nordpass.com/hc/en-us/articles/360006700458-Premium-vs-Free-version-of-NordPass) describes one active session at a time on the free plan, while its [pricing page](https://nordpass.com/plans/) lists access on multiple devices.",
	dashlaneFree: "Dashlane [ended its free plan](https://www.dashlane.com/blog/dashlane-free-ending) on 16 September 2025.",
	onePasswordFree: "1Password offers [a free trial](https://1password.com/pricing/personal) instead of a free plan.",
	lastpassFree: "LastPass Free works on [one device type](https://www.lastpass.com/pricing/lastpass-premium-vs-free), computers or mobile devices.",
	bitwardenCompany: "Bitwarden Inc. is [incorporated in Delaware](https://bitwarden.com/terms/), USA.",
	protonCompany: "Proton AG is [a Swiss company](https://proton.me/legal/terms) in Geneva.",
	nordpassCompany:
		"NordPass is made by Nord Security, whose [global headquarters are in Lithuania](https://investlithuania.com/success-stories/nord-security/). Its [business terms](https://business.nordsec.com/legal/terms-of-service/nordpass) name Nord Security Inc. in the USA.",
	dashlaneCompany: "Dashlane provides its service through [Dashlane USA, Inc. in New York and Dashlane SAS, a French company](https://www.dashlane.com/terms).",
	onePasswordCompany: "1Password is [a Canadian company](https://1password.com/legal/privacy) with headquarters in Toronto.",
	lastpassCompany: "LastPass is operated by [LastPass US LP](https://www.lastpass.com/legal-center/terms-of-service/personal).",
	passkyData: "You choose the server in the European Union or in the United States when you create your account, or run your own.",
	bitwardenData: "Bitwarden offers [storage in the European Union or the United States](https://bitwarden.com/help/server-geographies/).",
	protonData: "Proton Pass stores data on servers [only in Switzerland, Germany or Norway](https://proton.me/pass/privacy-policy).",
	nordpassData:
		"NordPass lets [business customers choose a data center](https://support.nordpass.com/hc/en-us/articles/18335505191441-Multiple-data-centers-for-NordPass-business-FAQs) in the EU or the USA. We found no such choice for personal plans.",
	dashlaneData:
		"Dashlane stores encrypted data [in its EU region by default](https://support.dashlane.com/hc/en-us/articles/360012686840-Security-at-Dashlane).",
	onePasswordData: "Accounts on 1Password.eu are [stored in the European Union](https://support.1password.com/regions/).",
	lastpassData:
		"LastPass says that [personal accounts are stored in the United States](https://support.lastpass.com/help/if-i-have-linked-my-personal-account-where-is-my-data-stored), while business customers can ask for storage in Europe.",
	dashlaneSource: "Dashlane publishes the source of its [mobile apps](https://github.com/Dashlane) under a non-commercial licence.",
	bitwardenLicense: "Some features of a self-hosted Bitwarden server need [a license file](https://bitwarden.com/help/licensing-on-premise/) from a paid plan.",
	bitwardenSso:
		"Bitwarden's [social login feature request](https://community.bitwarden.com/t/social-third-party-login/13064?page=3) was still active in November 2026.",
	onePasswordSso: "1Password [saves which provider you use to sign in to a website](https://support.1password.com/sign-in-with-provider/).",
	lastpassSso:
		"[LastPass Support](https://community.lastpass.com/discussion/1309/so-many-apps-today-use-alternate-methods-for-logging-in-lastpass-needs-to-be-able-to-store-that-info-too) says it does not store login details for accounts that use providers such as Google, Microsoft or Apple.",
	lastpassCodes:
		"LastPass offers codes for saved logins [on its Teams and Business plans](https://support.lastpass.com/s/document-item?language=en_US&bundleId=lastpass&topicId=LastPass/about_totps_for_your_password_items.html).",
	bitwardenHealth:
		"Bitwarden's [vault health reports](https://bitwarden.com/help/reports/) need Premium. On the free plan, the browser extension [shows how many passwords are weak or reused](https://bitwarden.com/help/browser-extension-vault-health-reports/).",
	nordpassHealth:
		"NordPass Premium has [Password Health](https://support.nordpass.com/hc/en-us/articles/360012506958-Password-Health). We could not confirm whether the free plan includes it.",
	lastpassHealth:
		"LastPass [offers its Security Dashboard](https://support.lastpass.com/s/document-item?language=en_US&bundleId=lastpass&topicId=LastPass%2Fsecurity-bulletin-recommended-actions-free-premium-families.html&_LANG=enus) to Premium and Families subscribers.",
	protonFields: "Proton Pass includes custom fields for logins [in its paid plans](https://proton.me/support/pass-custom-field).",
	dashlaneKeys:
		"Dashlane supports security keys for [passwordless login](https://support.dashlane.com/hc/en-us/articles/26705672883602-Passwordless-login-with-a-security-key). We found no statement about using them as a second factor.",
	passkyIp: "New Passky sessions work only from the IP address that was used to sign in.",
	bitwardenSession:
		"Bitwarden's public [token validation code](https://github.com/bitwarden/server/blob/main/src/SharedWeb/Utilities/ServiceCollectionExtensions.cs) contains no check of the sign-in IP address or of a device key.",
	passkyDevice:
		"Passky apps agree on a session key with X448 + ML-KEM-1024 and prove every request with HMAC-SHA-512, so a copied token is refused. Malware that copies the whole saved session from a device is not stopped.",
	protonAgent: "Proton Pass includes [its SSH agent](https://proton.me/support/ssh-agent) in the paid plans.",
	lastpassAgent:
		"LastPass [describes storing SSH keys in Secure Notes](https://blog.lastpass.com/posts/supply-chain-attacks), while an [independent comparison lists no SSH agent](https://passwordmanagermanager.com/password-managers/lastpass). Storing a key in a note does not make it available to SSH clients.",
	passkySsh: "ML-DSA-44 + Ed25519.",
	bitwardenSsh: "Bitwarden supports [Ed25519 and RSA keys](https://bitwarden.com/help/about-ssh/).",
	onePasswordSsh: "1Password supports [Ed25519 and RSA keys](https://www.1password.dev/ssh/manage-keys).",
	passkyPgp: "Including post-quantum ML-DSA-87 + Ed448 keys (OpenPGP v6, RFC 9580).",
	xchacha:
		"XChaCha20-Poly1305 can encrypt a practically unlimited number of messages with random nonces and needs no special hardware to resist timing attacks, according to the [libsodium documentation](https://doc.libsodium.org/secret-key_cryptography/aead). AES-256 is a secure standard too, and yellow only means that it does not have both of these properties.",
	argon:
		"Green marks Argon2, a [memory-hard function](https://www.rfc-editor.org/rfc/rfc9106.html) that makes guessing passwords on special hardware more expensive. [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) recommends Argon2id first, and accepts bcrypt and PBKDF2 with strong settings.",
	bitwardenVault: "Bitwarden accounts created from November 2026 use a newer encryption scheme.",
	secretKey: "1Password adds a random 128-bit [Secret Key](https://agilebits.github.io/security-design/deepKeys.html) to the master password.",
	passkyIndex:
		"Passky keeps an encrypted index of every item on the server, and each device remembers the newest revision it saw, so a server that hides, adds, changes or rolls back items is noticed.",
	study:
		"A [2026 study by ETH Zurich and USI](https://eprint.iacr.org/2026/058) examined how Bitwarden, Dashlane and LastPass behave with a malicious server. The companies have responded, and Bitwarden says it addressed all reported issues, so please read the current statements of [Bitwarden](https://bitwarden.com/blog/security-through-transparency-eth-zurich-audits-bitwarden-cryptography/), [Dashlane](https://www.dashlane.com/blog/zero-knowledge-malicious-server) and [LastPass](https://blog.lastpass.com/posts/details-on-hardening-in-response-to-eth-zurich-reported-security-issues).",
	bitwardenSharing: "Bitwarden's [free organization](https://bitwarden.com/help/about-organizations/) has two members, you and one other person.",
	protonSharing: "[Proton Pass Free](https://proton.me/pass/pricing) shares vaults with up to 2 people.",
	nordpassSharing:
		"NordPass offers [sharing of items](https://support.nordpass.com/hc/en-us/articles/40567221760529-How-to-share-NordPass-items-on-desktop-devices) to Premium and Business users.",
	passkySharing:
		"Green marks protection against future quantum computers, which [ML-KEM](https://csrc.nist.gov/pubs/fips/203/final) is made for. RSA-2048 and X25519 are secure against the computers of today.",
	bitwardenVerify:
		"Bitwarden shows [fingerprint phrases](https://bitwarden.com/help/fingerprint-phrase/) that can be compared when people are added to an organization.",
	protonVerify:
		"Proton describes automatic key checks in its [Key Transparency paper](https://proton.me/files/proton_keytransparency_whitepaper.pdf). We could not confirm how Proton Pass uses them today.",
};
type NoteKey = keyof typeof noteTexts;

const yes: Cell = ["Yes", "good"];
const notFound: Cell = ["Not found", "plain"];
const unverified: Cell = ["Unverified", "plain"];
const plain = (text: string, note?: NoteKey): Cell => (note ? [text, "plain", note] : [text, "plain"]);

type Row = [label: string, cells: Cell[]];

export const groups: [title: string, rows: Row[]][] = [
	[
		"Price",
		[
			["Premium price", ["€2.00/mo", "€1.53/mo", "€2.99/mo", "€2.99/mo", "€3.93/mo", "€3.65/mo", "€2.90/mo"].map((price) => plain(price))],
			[
				"Free plan",
				[
					["100 passwords", "mixed"],
					["Unlimited", "good"],
					["Unlimited", "good"],
					["Yes", "good", "nordpassFree"],
					["No", "bad", "dashlaneFree"],
					["No", "bad", "onePasswordFree"],
					["1 device type", "mixed", "lastpassFree"],
				],
			],
		],
	],
	[
		"Location",
		[
			[
				"Company based in",
				[
					plain("Slovenia (EU)"),
					plain("USA", "bitwardenCompany"),
					plain("Switzerland", "protonCompany"),
					plain("Lithuania (EU)", "nordpassCompany"),
					plain("USA and\nFrance", "dashlaneCompany"),
					plain("Canada", "onePasswordCompany"),
					plain("USA", "lastpassCompany"),
				],
			],
			[
				"Data stored in Europe",
				[
					["Yes", "good", "passkyData"],
					["Yes", "good", "bitwardenData"],
					["Yes", "good", "protonData"],
					["Business plans", "mixed", "nordpassData"],
					["Yes", "good", "dashlaneData"],
					["Yes", "good", "onePasswordData"],
					["Business plans", "mixed", "lastpassData"],
				],
			],
		],
	],
	[
		"Openness",
		[
			["Open source", [yes, yes, yes, notFound, ["Partial", "mixed", "dashlaneSource"], notFound, notFound]],
			["Self-hosting", [yes, ["Paid features\nneed a license", "mixed", "bitwardenLicense"], notFound, notFound, notFound, notFound, notFound]],
		],
	],
	[
		"Features",
		[
			["Linux app", [yes, yes, yes, yes, notFound, yes, notFound]],
			["Passkeys", [yes, yes, yes, yes, yes, yes, yes]],
			[
				"SSO reminders",
				[yes, ["Requested", "mixed", "bitwardenSso"], unverified, unverified, unverified, ["Yes", "good", "onePasswordSso"], ["No", "bad", "lastpassSso"]],
			],
			["Authenticator codes", [yes, ["Premium", "mixed"], ["Premium", "mixed"], ["Premium", "mixed"], yes, yes, ["Business plans", "mixed", "lastpassCodes"]]],
			[
				"Password health",
				[yes, ["Premium", "mixed", "bitwardenHealth"], yes, ["Premium", "mixed", "nordpassHealth"], yes, yes, ["Premium", "mixed", "lastpassHealth"]],
			],
			["Custom fields", [yes, yes, ["Premium", "mixed", "protonFields"], yes, unverified, yes, yes]],
			["Security keys for 2FA", [yes, yes, yes, yes, plain("See note", "dashlaneKeys"), yes, ["Premium", "mixed"]]],
			["IP-bound sessions", [["Yes", "good", "passkyIp"], ["No", "bad", "bitwardenSession"], unverified, unverified, unverified, unverified, unverified]],
			[
				"Device-bound sessions",
				[["Yes", "good", "passkyDevice"], ["No", "bad", "bitwardenSession"], unverified, unverified, unverified, unverified, unverified],
			],
			["SSH agent", [yes, yes, ["Premium", "mixed", "protonAgent"], notFound, notFound, yes, ["No", "bad", "lastpassAgent"]]],
			[
				"Post-quantum SSH keys",
				[["Yes", "good", "passkySsh"], ["No", "bad", "bitwardenSsh"], notFound, notFound, notFound, ["No", "bad", "onePasswordSsh"], notFound],
			],
			["PGP key generation", [["Yes", "good", "passkyPgp"], notFound, notFound, notFound, notFound, notFound, notFound]],
		],
	],
	[
		"Encryption",
		[
			[
				"Vault encryption",
				[
					["XChaCha20-\nPoly1305", "good", "xchacha"],
					["AES-256", "mixed", "bitwardenVault"],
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
					["Argon2id", "good", "argon"],
					["PBKDF2 or\nArgon2id", "mixed"],
					["bcrypt", "mixed"],
					["Argon2id", "good"],
					["Argon2d", "good"],
					["PBKDF2", "mixed", "secretKey"],
					["PBKDF2", "mixed"],
				],
			],
			[
				"Vault tamper detection",
				[
					["Yes", "good", "passkyIndex"],
					plain("See note", "study"),
					unverified,
					unverified,
					plain("See note", "study"),
					unverified,
					plain("See note", "study"),
				],
			],
		],
	],
	[
		"Sharing",
		[
			["Password sharing", [yes, yes, yes, yes, yes, yes, yes]],
			[
				"Sharing on free plan",
				[
					yes,
					["1 person", "mixed", "bitwardenSharing"],
					["2 people", "mixed", "protonSharing"],
					["No", "bad", "nordpassSharing"],
					plain("No free plan"),
					plain("No free plan"),
					["One-to-one", "mixed"],
				],
			],
			[
				"Sharing encryption",
				[
					["X25519 +\nML-KEM-768", "good", "passkySharing"],
					["RSA-2048", "mixed"],
					["Curve25519", "mixed"],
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
					["Organizations", "mixed", "bitwardenVerify"],
					plain("Unverified", "protonVerify"),
					unverified,
					plain("See note", "study"),
					unverified,
					plain("See note", "study"),
				],
			],
		],
	],
];

const rows = groups.flatMap(([, rows]) => rows);

const keys = [...new Set(rows.flatMap(([, cells]) => cells.flatMap(([, , note]) => note ?? [])))];

/** The numbered notes, in the order in which the table uses them. */
export const notes = keys.map((key) => noteTexts[key]);

/** The number of the note of a cell, starting with 1, or 0 without a note. */
export const noteNumber = ([, , note]: Cell) => (note ? keys.indexOf(note) + 1 : 0);

export const legend = [
	"Personal plans, price per month with yearly billing, without first-year discounts, in EUR as listed for EU visitors. Bitwarden bills only in USD, so its $1.65 is converted at the ECB rate of 4 December 2026.",
	"Made by Passky from public information of each company, checked in December 2026. Products and prices change, so please check the website of the company before you decide.",
	"Not found means that we found no mention of the feature in the public documentation of the company. Unverified means that we could not confirm whether the feature exists.",
	"Other product names are trademarks of their owners, who are not affiliated with Passky and did not take part in this comparison.",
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
/** Lines of text under the table, about as long as the table is wide. */
const lineLength = 185;
const footer = [...legend, ...notes.map((note, index) => `${index + 1}. ${withoutLinks(note)}`)].flatMap(wrap);
const height = margin + tableHeight + 22 + footer.length * 22;

function withoutLinks(markdown: string): string {
	return markdown.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}

function wrap(text: string): string[] {
	const lines = [""];
	for (const word of text.split(" ")) {
		const line = lines.at(-1)!;
		if (line && line.length + word.length >= lineLength) lines.push(`    ${word}`);
		else lines[lines.length - 1] = line ? `${line} ${word}` : word;
	}
	return lines;
}

function superscript(number: number): string {
	return number ? [...String(number)].map((digit) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(digit)]).join("") : "";
}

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
			cells.forEach((value, column) => {
				const [text, tone] = value;
				parts.push(cell(text + superscript(noteNumber(value)), center(column), middle, tone === "plain" ? theme.text : theme[tone]));
			});
			top += rowHeight;
		}
	}

	parts.push(
		...boxes.map(
			([top, height]) =>
				`<rect x="${margin + labelWidth}" y="${top}" width="${columnWidth}" height="${height}" fill="none" stroke="${theme.highlightBorder}" stroke-width="2"/>`,
		),
	);
	footer.forEach((line, index) =>
		parts.push(
			`<text xml:space="preserve" x="${margin + 4}" y="${margin + tableHeight + 26 + index * 22}" font-size="14" fill="${theme.muted}">${escape(line)}</text>`,
		),
	);
	parts.push("</svg>");

	return `${parts.join("\n")}\n`;
}

function markdown(): string {
	const header = `| Feature | ${managers.join(" | ")} |`;
	const divider = `| --- | ${managers.map(() => ":---:").join(" | ")} |`;
	const body = groups.flatMap(([title, rows]) => [
		`| **${title}** | ${managers.map(() => "").join(" | ")} |`,
		...rows.map(([label, cells]) => `| ${label} | ${cells.map((value) => flat(value[0]) + superscript(noteNumber(value))).join(" | ")} |`),
	]);

	const numbered = notes.map((note, index) => `${index + 1}. ${note}`);

	return [header, divider, ...body, "", ...legend.flatMap((text) => [text, ""]), ...numbered].join("\n");
}

if (import.meta.main) {
	const folder = join(import.meta.dir, "..", "docs", "images");
	for (const [name, theme] of Object.entries(themes)) await Bun.write(join(folder, `comparison-${name}.svg`), render(theme));

	const readme = join(import.meta.dir, "..", "README.md");
	const block = /(<!-- comparison -->)[\s\S]*?(<!-- \/comparison -->)/;
	const page = await Bun.file(readme).text();
	if (!block.test(page)) throw new Error("README.md has no comparison block");
	await Bun.write(
		readme,
		page.replace(block, (_, start: string, end: string) => `${start}\n\n${markdown()}\n\n${end}`),
	);
}
