const functions = require("firebase-functions");
const admin = require("firebase-admin");
const sgMail = require("@sendgrid/mail");

admin.initializeApp();

exports.sendEmail = functions.https.onCall(async (data, context) => {
  const { to, imageUri, message } = data;

  // Validate required fields
  if (!to || !imageUri || !message) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "Missing required fields: to, imageUri, message"
    );
  }

  // Validate email format
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(to)) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "Invalid email format"
    );
  }

  // Check if user is authenticated
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "User must be authenticated to send emails"
    );
  }

  try {
    // Set SendGrid API key from environment variable
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
     
    const msg = {
      to,
      from: "info@qemplate.com",
      templateId: "d-7c3db50ed49a43a98cde6720394ccf04",
      dynamicTemplateData: {
        message,
        imageUri,
      },
    };

    await sgMail.send(msg);
    return { success: true };
  } catch (error) {
    console.error("Error sending email:", error);
    throw new functions.https.HttpsError(
      "internal",
      "Failed to send email",
      error.message
    );
  }
});
