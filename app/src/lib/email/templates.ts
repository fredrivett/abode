import { getInviteUrl } from "@/lib/invites";
import { X_URL } from "@/lib/social";
import { getAppBaseUrl } from "@/lib/url";

/**
 * Shared constants for email templates
 */
export const ABODE_TAGLINE = "your digital home";
export const ABODE_DESCRIPTION =
  "abode is your digital home — the place to store what matters and share a subset of that with the world.";

const EMAIL_FOOTER = `---
abode — ${ABODE_TAGLINE}`;

/**
 * HTML helper functions for consistent styling across all emails
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function htmlLink(text: string, url: string): string {
  return `<a href="${escapeHtml(url)}" style="text-decoration: underline;">${escapeHtml(text)}</a>`;
}

function htmlFooter(): string {
  return `<p style="color: #666; border-top: 1px solid #ddd; padding-top: 1em; margin-top: 2em;">
abode — ${ABODE_TAGLINE}
</p>`;
}

/**
 * Email template for user-to-user invites
 */
export function getUserInviteEmail(options: {
  inviterName: string;
  inviteToken: string;
  /** Share invites: the shared item to save once they've joined */
  saveItemId?: string;
}): { subject: string; text: string; html: string } {
  const inviteUrl = getInviteUrl(options.inviteToken, {
    saveItemId: options.saveItemId,
  });
  const websiteUrl = getAppBaseUrl();

  const subject = `${options.inviterName} invited you to join abode`;

  const text = `${options.inviterName} thinks you'd love abode!

${ABODE_DESCRIPTION}

click here to accept your invite and create your account:
${inviteUrl}

this invite link expires in 7 days.

${EMAIL_FOOTER}
`;

  // HTML version with link on first "abode" in description
  const descriptionWithLink = ABODE_DESCRIPTION.replace(
    "abode",
    htmlLink("abode", websiteUrl),
  );

  const html = `<p>${escapeHtml(options.inviterName)} thinks you'd love abode!</p>

<p>${descriptionWithLink}</p>

<p>click here to accept your invite and create your account:<br>
${htmlLink(inviteUrl, inviteUrl)}</p>

<p>this invite link expires in 7 days.</p>

${htmlFooter()}`;

  return { subject, text, html };
}

/**
 * Email template for waitlist confirmation
 */
export function getWaitlistConfirmationEmail(options: { position?: number }): {
  subject: string;
  text: string;
  html: string;
} {
  const subject = "you're on the abode waitlist";

  let positionText = "";
  let positionHtml = "";
  if (options.position && options.position >= 50) {
    positionText = `you're #${options.position} in line. `;
    positionHtml = `<p>you're #${options.position} in line.</p>\n\n`;
  }

  const text = `you're on the list!

${positionText}we'll email you when it's your turn to join abode.

in the meantime, follow us for updates:
${X_URL}

${EMAIL_FOOTER}
`;

  const html = `<p>you're on the list!</p>

${positionHtml}<p>we'll email you when it's your turn to join abode.</p>

<p>in the meantime, ${htmlLink("follow us for updates", X_URL)}.</p>

${htmlFooter()}`;

  return { subject, text, html };
}

/**
 * Email template for waitlist promotion (when admin invites from waitlist)
 */
export function getWaitlistInviteEmail(options: { inviteToken: string }): {
  subject: string;
  text: string;
  html: string;
} {
  const inviteUrl = getInviteUrl(options.inviteToken);
  const websiteUrl = getAppBaseUrl();

  const subject = "you're in! your abode invite is ready";

  const text = `thanks for waiting — your exclusive access is ready!

you've been invited to join abode. click here to create your account:
${inviteUrl}

this invite link expires in 7 days.

we're in the early days and would love your feedback — just reply to this email with any thoughts.

we're excited to have you!

fred (founder @ abode)

${EMAIL_FOOTER}
`;

  const html = `<p>thanks for waiting — your exclusive access is ready!</p>

<p>you've been invited to join ${htmlLink("abode", websiteUrl)}. ${htmlLink("click here", inviteUrl)} to create your account.</p>

<p>this invite link expires in 7 days.</p>

<p>we're in the early days and would love your feedback — just reply to this email with any thoughts.</p>

<p>we're excited to have you!</p>

<p>fred (founder @ abode)</p>

${htmlFooter()}`;

  return { subject, text, html };
}

/**
 * Admin notification types
 */
export type AdminNotificationType =
  | "waitlist_signup"
  | "user_invited"
  | "account_created"
  | "account_deleted"
  | "item_processing_failed";

export type AdminNotificationData =
  | {
      type: "waitlist_signup";
      email: string;
      position: number;
      referralSource?: string;
    }
  | {
      type: "user_invited";
      inviterEmail: string;
      inviterUsername: string;
      inviteeEmail: string;
    }
  | {
      type: "account_created";
      email: string;
      username: string;
      origin: "user" | "waitlist" | "admin" | "direct";
      inviterUsername?: string;
      inviterEmail?: string;
    }
  | {
      type: "account_deleted";
      email: string;
      username: string;
      deletedBy: "self" | "admin";
      adminEmail?: string;
    }
  | {
      type: "item_processing_failed";
      /** A ProcessingErrorReason */
      reason: string;
      task: string;
      itemId?: string;
      count?: number;
      /** The error's name and message, truncated; admin-only */
      error?: string;
      /** Length of the dedupe window the alert was sent in */
      windowHours: number;
    };

/**
 * Email template for admin notifications
 */
export function getAdminNotificationEmail(data: AdminNotificationData): {
  subject: string;
  text: string;
  html: string;
} {
  switch (data.type) {
    case "waitlist_signup": {
      const subject = `[abode] waitlist signup: ${data.email}`;
      const refInfo = data.referralSource
        ? `\nreferral source: ${data.referralSource}`
        : "";

      // pre-filled mailto so we can reply to the signup in one click
      const inviteMailtoSubject = "just sent you abode access";
      const inviteMailtoBody = `hey [name],

thanks for signing up for early access to abode! i just sent you an invite to try it out.

it's still got a lot of rough edges but would love any raw feedback especially on the areas that suck and need improving.

any questions feel free to email me anytime.

cheers!
fred.`;
      // keep @ literal (valid in a mailto target) but encode any other
      // uri-significant chars (e.g. # / %) in the recipient address
      const encodedRecipient = encodeURIComponent(data.email).replace(
        /%40/g,
        "@",
      );
      const inviteMailto = `mailto:${encodedRecipient}?subject=${encodeURIComponent(inviteMailtoSubject)}&body=${encodeURIComponent(inviteMailtoBody)}`;

      const text = `new waitlist signup

email: ${data.email}
position: #${data.position}${refInfo}

${EMAIL_FOOTER}
`;

      const html = `<p><strong>new waitlist signup</strong></p>

<p>
<strong>email:</strong> ${htmlLink(data.email, inviteMailto)}<br>
<strong>position:</strong> #${data.position}${data.referralSource ? `<br><strong>referral source:</strong> ${escapeHtml(data.referralSource)}` : ""}
</p>

${htmlFooter()}`;

      return { subject, text, html };
    }

    case "user_invited": {
      const subject = `[abode] invite sent: ${data.inviterUsername} → ${data.inviteeEmail}`;

      const text = `user invite sent

${data.inviterUsername} (${data.inviterEmail}) invited:
${data.inviteeEmail}

${EMAIL_FOOTER}
`;

      const html = `<p><strong>user invite sent</strong></p>

<p>
<strong>${escapeHtml(data.inviterUsername)}</strong> (${escapeHtml(data.inviterEmail)}) invited:<br>
${escapeHtml(data.inviteeEmail)}
</p>

${htmlFooter()}`;

      return { subject, text, html };
    }

    case "account_created": {
      const inviteInfo =
        data.origin === "user" && data.inviterUsername
          ? ` (invited by ${data.inviterUsername})`
          : data.origin === "waitlist"
            ? " (from waitlist)"
            : data.origin === "admin"
              ? " (admin invite)"
              : "";

      const subject = `[abode] new account: ${data.username}${inviteInfo}`;

      let text = `new account created

email: ${data.email}
username: ${data.username}
origin: ${data.origin}`;

      if (data.origin === "user" && data.inviterUsername) {
        text += `\ninvited by: ${data.inviterUsername} (${data.inviterEmail})`;
      }

      text += `\n\n${EMAIL_FOOTER}\n`;

      let html = `<p><strong>new account created</strong></p>

<p>
<strong>email:</strong> ${escapeHtml(data.email)}<br>
<strong>username:</strong> ${escapeHtml(data.username)}<br>
<strong>origin:</strong> ${escapeHtml(data.origin)}`;

      if (data.origin === "user" && data.inviterUsername) {
        html += `<br><strong>invited by:</strong> ${escapeHtml(data.inviterUsername)} (${escapeHtml(data.inviterEmail ?? "")})`;
      }

      html += `</p>

${htmlFooter()}`;

      return { subject, text, html };
    }

    case "account_deleted": {
      const deletedByInfo =
        data.deletedBy === "admin" && data.adminEmail
          ? ` by admin (${data.adminEmail})`
          : " (self-deleted)";

      const subject = `[abode] account deleted: ${data.username}${deletedByInfo}`;

      let text = `account deleted

email: ${data.email}
username: ${data.username}
deleted by: ${data.deletedBy}`;

      if (data.deletedBy === "admin" && data.adminEmail) {
        text += `\nadmin: ${data.adminEmail}`;
      }

      text += `\n\n${EMAIL_FOOTER}\n`;

      let html = `<p><strong>account deleted</strong></p>

<p>
<strong>email:</strong> ${escapeHtml(data.email)}<br>
<strong>username:</strong> ${escapeHtml(data.username)}<br>
<strong>deleted by:</strong> ${escapeHtml(data.deletedBy)}`;

      if (data.deletedBy === "admin" && data.adminEmail) {
        html += `<br><strong>admin:</strong> ${escapeHtml(data.adminEmail)}`;
      }

      html += `</p>

${htmlFooter()}`;

      return { subject, text, html };
    }

    case "item_processing_failed": {
      const base = getAppBaseUrl();
      const processingUrl = `${base}/admin/processing`;
      const itemUrl = data.itemId ? `${base}/admin/items/${data.itemId}` : null;
      const subject = `[abode] items failing: ${data.reason}`;
      const affected =
        data.count !== undefined ? `\nitems affected: ${data.count}` : "";

      const text = `item processing is failing

reason: ${data.reason}
task: ${data.task}${affected}${data.error ? `\nerror: ${data.error}` : ""}${itemUrl ? `\nitem: ${itemUrl}` : ""}

all failing items: ${processingUrl}

more failures for this reason in the same ${data.windowHours}-hour window won't send another email.

${EMAIL_FOOTER}
`;

      const html = `<p><strong>item processing is failing</strong></p>

<p>
<strong>reason:</strong> ${escapeHtml(data.reason)}<br>
<strong>task:</strong> ${escapeHtml(data.task)}${data.count !== undefined ? `<br><strong>items affected:</strong> ${data.count}` : ""}${data.error ? `<br><strong>error:</strong> <code>${escapeHtml(data.error)}</code>` : ""}${itemUrl ? `<br><strong>item:</strong> ${htmlLink(data.itemId ?? "", itemUrl)}` : ""}
</p>

<p>${htmlLink("all failing items", processingUrl)}</p>

<p>more failures for this reason in the same ${data.windowHours}-hour window won't send another email.</p>

${htmlFooter()}`;

      return { subject, text, html };
    }
  }
}

/**
 * Email template for user account deletion confirmation
 */
export function getUserAccountDeletionEmail(): {
  subject: string;
  text: string;
  html: string;
} {
  const subject = "your abode account has been deleted";

  const text = `your abode account has been permanently deleted.

all of your data has been removed from our systems.

if you did not request this deletion, please contact us immediately at fred@abode.fyi.

we're sorry to see you go.

${EMAIL_FOOTER}
`;

  const html = `<p>your abode account has been permanently deleted.</p>

<p>all of your data has been removed from our systems.</p>

<p><strong>if you did not request this deletion, please contact us immediately at ${htmlLink("fred@abode.fyi", "mailto:fred@abode.fyi")}.</strong></p>

<p>we're sorry to see you go.</p>

${htmlFooter()}`;

  return { subject, text, html };
}

/**
 * Email sent when a requested data export has finished building. Links to the
 * export settings page (which serves the download) rather than the archive
 * itself, so the link needs a signed-in session and outlives any signed URL.
 */
export function getDataExportReadyEmail(options: {
  itemCount: number;
  expiresAt: Date;
}): {
  subject: string;
  text: string;
  html: string;
} {
  const exportUrl = `${getAppBaseUrl()}/settings/export`;
  const items = `${options.itemCount} ${options.itemCount === 1 ? "item" : "items"}`;
  // e.g. "5 October 2026 at 14:30 UTC" — the archive goes at this exact time
  const expires = `${new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(options.expiresAt)} UTC`;

  const subject = "your abode export is ready";

  const text = `your abode export is ready to download — ${items}, plus your rooms and profile.

download it here: ${exportUrl}

the download is available until ${expires}.

if you didn't request this export, please contact us at fred@abode.fyi.

${EMAIL_FOOTER}
`;

  const html = `<p>your abode export is ready to download — ${escapeHtml(items)}, plus your rooms and profile.</p>

<p>${htmlLink("download your export", exportUrl)}</p>

<p>the download is available until ${escapeHtml(expires)}.</p>

<p>if you didn't request this export, please contact us at ${htmlLink("fred@abode.fyi", "mailto:fred@abode.fyi")}.</p>

${htmlFooter()}`;

  return { subject, text, html };
}
