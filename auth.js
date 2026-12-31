
import "dotenv/config";
import { MongoClient } from "mongodb";
import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";

if (!process.env.MONGODB_URI) {
  throw new Error("MONGODB_URI is not configured");
}

if (!process.env.BETTER_AUTH_SECRET) {
  throw new Error("BETTER_AUTH_SECRET is not configured");
}

const client = new MongoClient(process.env.MONGODB_URI);

export const db = client.db("studiospace");

// Reuse the same connection promise across serverless invocations.
let connectionPromise;

export async function connectDB() {
  if (!connectionPromise) {
    connectionPromise = client.connect()
      .then(async () => {
        await client.db("admin").command({ ping: 1 });
        console.log("MongoDB connected successfully!");
        return client;
      })
      .catch((error) => {
        connectionPromise = null;
        console.error("MongoDB connection failed:", error);
        throw error;
      });
  }

  return connectionPromise;
}

export const auth = betterAuth({
  baseURL: process.env.CLIENT_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: mongodbAdapter(db),

  trustedOrigins: [
    process.env.CLIENT_URL,
  ].filter(Boolean),

  emailAndPassword: {
    enabled: true,
    minPasswordLength: 6,
    autoSignIn: false,
  },

  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID || "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
    },
  },
});
