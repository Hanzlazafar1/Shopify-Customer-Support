import crypto from "crypto";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";

// =========================================================================
// 1. ENVIRONMENT CONFIGURATION KEYS & TYPE SCHEMAS DEFINITION
// =========================================================================
const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

// Fallback encryption key mapping for local development environments
const ENCRYPTION_KEY = process.env.ENCRYPTION_SECRET_KEY 
  ? Buffer.from(process.env.ENCRYPTION_SECRET_KEY, "hex")
  : crypto.scryptSync("fallback-secret-pass-key-change-in-prod", "salt", 32);

export interface CustomMailboxCredentials {
  email: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  appPassword: string;
}

// =========================================================================
// 2. CRYPTO SECURITY UTILITY SUB-ENGINE (AES-256-GCM CAPABILITIES)
// =========================================================================

/**
 * Encrypts a raw text string value using authenticated AES-256-GCM configurations.
 * Prevents plain-text data leaks inside the database layer rows.
 */
export function encryptCredential(text: string): string {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, ENCRYPTION_KEY, iv);
  
  let encrypted = cipher.update(text, "utf8", "hex");
  encrypted += cipher.final("hex");
  
  const authTag = cipher.getAuthTag().toString("hex");
  
  // Format string composition structure: iv_hex:auth_tag_hex:encrypted_payload_hex
  return `${iv.toString("hex")}:${authTag}:${encrypted}`;
}

/**
 * Decrypts an authenticated encrypted string value back into a raw plain text string.
 * Automatically throws verification failure loops if text manipulation occurs.
 */
export function decryptCredential(encryptedData: string): string {
  const parts = encryptedData.split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted serialization data structure configuration.");
  }

  const iv = Buffer.from(parts[0], "hex");
  const authTag = Buffer.from(parts[1], "hex");
  const encryptedText = Buffer.from(parts[2], "hex");

  const decipher = crypto.createDecipheriv(ALGORITHM, ENCRYPTION_KEY, iv);
  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(encryptedText, "hex", "utf8");
  decrypted += decipher.final("utf8");

  return decrypted;
}

// =========================================================================
// 3. SERVER CONNECTION VALIDATION PIPELINE ENGINE
// =========================================================================

/**
 * Executes a live, isolated connection handshake test to the external IMAP server.
 * Verifies that inbound message checking configuration arrays function seamlessly.
 */
export async function testImapConnection(creds: CustomMailboxCredentials): Promise<boolean> {
    const client = new ImapFlow({
      host: creds.imapHost,
      port: creds.imapPort,
      secure: creds.imapPort === 993, // Auto-fallback authentication configuration mappings
      auth: {
        user: creds.email,
        pass: creds.appPassword,
      },
      logger: false, // Disables terminal runtime tracking logs for speed optimization
    });
  
    try {
      await client.connect();
      await client.logout();
      return true;
    } catch (error: any) {
      console.error(`[IMAP Handshake Failure]: ${error.message}`);
      throw new Error(`IMAP Connection Failed: ${error.message}`);
    }
  }
  
  /**
   * Executes an automated verification ping to the external SMTP server.
   * Ensures outbound response dispatch layers function correctly before deployment.
   */
  export async function testSmtpConnection(creds: CustomMailboxCredentials): Promise<boolean> {
    const transporter = nodemailer.createTransport({
      host: creds.smtpHost,
      port: creds.smtpPort,
      secure: creds.smtpPort === 465, // SSL configuration parameter routing vector
      auth: {
        user: creds.email,
        pass: creds.appPassword,
      },
      tls: {
        rejectUnauthorized: true, // Strong production SSL certificate validation check
      },
    });
  
    try {
      await transporter.verify();
      return true;
    } catch (error: any) {
      console.error(`[SMTP Handshake Failure]: ${error.message}`);
      throw new Error(`SMTP Connection Failed: ${error.message}`);
    }
  }
  
  /**
   * Combined verification utility orchestration vector.
   * Runs dual-pane server tests in parallel to confirm full mailbox sync.
   */
  export async function validateCustomMailbox(creds: CustomMailboxCredentials): Promise<boolean> {
    // Executes parallel server verification steps for speed optimization
    const [imapValid, smtpValid] = await Promise.all([
      testImapConnection(creds),
      testSmtpConnection(creds),
    ]);
  
    return imapValid && smtpValid;
  }
  

  // =========================================================================
// 4. OAUTH CORE TOKEN MANAGEMENT & EXCHANGE ENGINE (GOOGLE & MICROSOFT)
// =========================================================================

export interface OAuthTokenPayload {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    email: string;
  }
  
  /**
   * Exchanges a temporary authorization code from the Google callback endpoint 
   * for a permanent background token payload setup.
   */
  export async function exchangeGoogleOAuthCode(code: string): Promise<OAuthTokenPayload> {
    const tokenUrl = "https://googleapis.com";
    
    const payload = new URLSearchParams({
      code,
      client_id: process.env.GOOGLE_CLIENT_ID || "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
      redirect_uri: process.env.GOOGLE_REDIRECT_URI || "",
      grant_type: "authorization_code",
    });
  
    const response = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: payload.toString(),
    });
  
    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Google OAuth token exchange failed payload verification: ${errText}`);
    }
  
    const data = await response.json();
  
    // Fetches account details to capture the target customer support email address string safely
    const profileResponse = await fetch("https://googleapis.com", {
      headers: { Authorization: `Bearer ${data.access_token}` },
    });
    
    const profile = await profileResponse.json();
  
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || "", // Sent on the initial request flow mapping only
      expiresIn: data.expires_in,
      email: profile.email,
    };
  }
  
  /**
   * Exchanges a temporary authorization code from the Microsoft Azure callback 
   * framework for a Microsoft Graph API token payload setup.
   */
  export async function exchangeMicrosoftOAuthCode(code: string): Promise<OAuthTokenPayload> {
    const tokenUrl = `https://microsoftonline.com{process.env.MICROSOFT_TENANT_ID || "common"}/oauth2/v2.0/token`;
  
    const payload = new URLSearchParams({
      code,
      client_id: process.env.MICROSOFT_CLIENT_ID || "",
      client_secret: process.env.MICROSOFT_CLIENT_SECRET || "",
      redirect_uri: process.env.MICROSOFT_REDIRECT_URI || "",
      grant_type: "authorization_code",
      scope: "https://microsoft.com https://microsoft.com offline_access",
    });
  
    const response = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: payload.toString(),
    });
  
    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Microsoft OAuth token exchange failed infrastructure verification: ${errText}`);
    }
  
    const data = await response.json();
  
    // Fetches Microsoft Graph profile context data to target user email identity fields safely
    const profileResponse = await fetch("https://microsoft.com", {
      headers: { Authorization: `Bearer ${data.access_token}` },
    });
    
    const profile = await profileResponse.json();
  
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresIn: data.expires_in,
      email: profile.mail || profile.userPrincipalName,
    };
  }
  