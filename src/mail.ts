import nodemailer from "nodemailer";

import { config } from "./config.ts";

function escapeHtml(value: string): string {
	return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;");
}

export async function sendUsernameReminder(email: string, usernames: string[]): Promise<boolean> {
	const transporter = nodemailer.createTransport({
		host: config.mail.host,
		port: config.mail.port,
		secure: config.mail.useTls,
		auth: {
			user: config.mail.username,
			pass: config.mail.password,
		},
	});

	try {
		await transporter.sendMail({
			from: { name: "Passky", address: config.mail.username },
			replyTo: config.mail.username,
			to: email,
			subject: "Usernames under your email",
			text: `Usernames registered with your email: ${usernames.join(", ")}`,
			html: `<p>Usernames registered with your email:</p><ul>${usernames.map((username) => `<li><strong>${escapeHtml(username)}</strong></li>`).join("")}</ul>`,
		});

		return true;
	} catch {
		return false;
	} finally {
		transporter.close();
	}
}
