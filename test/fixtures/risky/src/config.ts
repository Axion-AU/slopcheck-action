// Fixture: the header line of a PEM private key. It is not a key — there is no
// body, no base64 and nothing to decrypt. It exists so the secret-pattern check
// has something unambiguous to match.
export const EXAMPLE_PRIVATE_KEY_HEADER = "-----BEGIN RSA PRIVATE KEY-----";
