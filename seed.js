import { auth, db, client } from "./auth.js";

const email = "demo@studiospace.com";
try {
  await auth.api.signUpEmail({ body: { name: "Demo Host", email, password: "Demo123" } });
} catch {
  console.log("Demo user already exists");
}
const list = [
  ["White Cyc Photo Loft", "Photo Studio", 25, "Banani, Dhaka", 4.9],
  ["Northlight Sound Stage", "Film Stage", 60, "Tejgaon, Dhaka", 4.8],
  ["The Quiet Room", "Podcast Lounge", 18, "Dhanmondi, Dhaka", 4.7],
  ["Bassline Recording Suite", "Music Suite", 30, "Uttara, Dhaka", 4.6],
  ["Clay and Canvas", "Workshop", 15, "Mirpur, Dhaka", 4.5],
  ["Daylight Portrait House", "Photo Studio", 22, "Gulshan, Dhaka", 4.4],
];
await db.collection("studios").insertMany(list.map(([title, category, rate, location, rating], i) => ({
  title, category, rate, location, rating,
  image: `https://picsum.photos/seed/studio${i}/800/500`,
  gallery: [`https://picsum.photos/seed/inside${i}/800/500`],
  deposit: 20, capacity: 8,
  amenities: ["Wi-Fi", "Air conditioning", "Parking"],
  overview: `${title} is a ready-to-use space for creators, with equipment access and host support.`,
  ownerEmail: email, ownerName: "Demo Host", reviews: [],
})));
console.log("Seeded");
await client.close();
