import express from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import { ObjectId } from "mongodb";
import { toNodeHandler, fromNodeHeaders } from "better-auth/node";
import { auth, db } from "./auth.js";
import { auth, db, connectDB } from "./auth.js";

const app = express();
const studios = db.collection("studios");
const bookings = db.collection("bookings");

// BetterAuth routes must come before express.json()
app.all("/api/auth/*splat", toNodeHandler(auth));
app.use(express.json());
app.use(cookieParser());

const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.CLIENT_URL.startsWith("https"),
};

// Make a JWT cookie for a logged in user
app.post("/api/jwt", async (req, res) => {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session) return res.status(401).json({ message: "Unauthorized" });
  const { email, name } = session.user;
  const token = jwt.sign({ email, name }, process.env.JWT_SECRET, { expiresIn: "1d" });
  res.cookie("token", token, { ...cookieOptions, maxAge: 86400000 }).json({ ok: true });
});
app.post("/api/logout", (req, res) => res.clearCookie("token", cookieOptions).json({ ok: true }));

function verify(req, res, next) {
  try {
    req.user = jwt.verify(req.cookies.token, process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ message: "Unauthorized" });
  }
}

// Only take the fields we expect from the form
function studioData(body) {
  const { title, category, image, location, overview } = body;
  return {
    title, category, image, location, overview,
    gallery: body.gallery || [],
    amenities: body.amenities || [],
    rate: Number(body.rate),
    deposit: Number(body.deposit),
    capacity: Number(body.capacity),
  };
}

/* ---------- Studios ---------- */
app.get("/api/studios", async (req, res) => {
  const { search, category, limit } = req.query;
  const query = {};
  if (category) query.category = category;
  if (search) {
    const safe = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    query.$or = [{ title: { $regex: safe, $options: "i" } }, { location: { $regex: safe, $options: "i" } }];
  }
  const list = await studios.find(query).sort({ rating: -1, _id: -1 }).limit(Number(limit) || 0).toArray();
  res.json(list);
});

app.get("/api/studios/:id", async (req, res) => {
  const studio = await studios.findOne({ _id: new ObjectId(req.params.id) });
  if (!studio) return res.status(404).json({ message: "Studio not found" });
  res.json(studio);
});

app.get("/api/my-studios", verify, async (req, res) => {
  res.json(await studios.find({ ownerEmail: req.user.email }).toArray());
});

app.post("/api/studios", verify, async (req, res) => {
  const result = await studios.insertOne({
    ...studioData(req.body),
    ownerEmail: req.user.email,
    ownerName: req.user.name,
    rating: 0,
    reviews: [],
  });
  res.status(201).json(result);
});

app.patch("/api/studios/:id", verify, async (req, res) => {
  const result = await studios.updateOne(
    { _id: new ObjectId(req.params.id), ownerEmail: req.user.email },
    { $set: studioData(req.body) }
  );
  if (!result.matchedCount) return res.status(403).json({ message: "This is not your studio" });
  res.json(result);
});

app.delete("/api/studios/:id", verify, async (req, res) => {
  const result = await studios.deleteOne({ _id: new ObjectId(req.params.id), ownerEmail: req.user.email });
  if (!result.deletedCount) return res.status(403).json({ message: "This is not your studio" });
  res.json(result);
});

app.post("/api/studios/:id/reviews", verify, async (req, res) => {
  const _id = new ObjectId(req.params.id);
  const review = { name: req.user.name, stars: Math.min(5, Math.max(1, Number(req.body.stars) || 5)), text: req.body.text };
  await studios.updateOne({ _id }, { $push: { reviews: review } });
  const studio = await studios.findOne({ _id });
  const rating = studio.reviews.reduce((sum, r) => sum + r.stars, 0) / studio.reviews.length;
  await studios.updateOne({ _id }, { $set: { rating: Number(rating.toFixed(1)) } });
  res.json({ ok: true });
});

/* ---------- Bookings ---------- */
// Two time slots overlap if each one starts before the other ends
function findClash(studioId, date, start, end) {
  return bookings.findOne({ studioId, date, status: "Confirmed", start: { $lt: end }, end: { $gt: start } });
}

app.post("/api/bookings", verify, async (req, res) => {
  const { studioId, date } = req.body;
  const start = Number(req.body.start);
  const end = Number(req.body.end);
  const today = new Date().toISOString().slice(0, 10);
  if (!date || date < today || !(start >= 0 && end <= 24 && start < end))
    return res.status(400).json({ message: "Choose a valid date and time" });
  const studio = await studios.findOne({ _id: new ObjectId(studioId) });
  if (!studio) return res.status(404).json({ message: "Studio not found" });
  if (await findClash(studioId, date, start, end))
    return res.status(409).json({ message: "This time is already booked. Pick another slot." });
  await bookings.insertOne({
    studioId, date, start, end,
    title: studio.title,
    total: (end - start) * studio.rate + studio.deposit,
    userEmail: req.user.email,
    ownerEmail: studio.ownerEmail,
    status: "Pending",
  });
  res.status(201).json({ ok: true });
});

app.get("/api/my-bookings", verify, async (req, res) => {
  res.json(await bookings.find({ userEmail: req.user.email }).sort({ date: -1 }).toArray());
});

app.get("/api/host-bookings", verify, async (req, res) => {
  res.json(await bookings.find({ ownerEmail: req.user.email }).sort({ date: -1 }).toArray());
});

app.patch("/api/bookings/:id", verify, async (req, res) => {
  const booking = await bookings.findOne({ _id: new ObjectId(req.params.id) });
  if (!booking) return res.status(404).json({ message: "Booking not found" });
  const { status } = req.body;
  const isHost = booking.ownerEmail === req.user.email;
  const allowed =
    (status === "Cancelled" && booking.status === "Pending" && (isHost || booking.userEmail === req.user.email)) ||
    (status === "Confirmed" && booking.status === "Pending" && isHost) ||
    (status === "Completed" && booking.status === "Confirmed" && isHost);
  if (!allowed) return res.status(403).json({ message: "You cannot do this" });
  if (status === "Confirmed" && (await findClash(booking.studioId, booking.date, booking.start, booking.end)))
    return res.status(409).json({ message: "Another booking is already confirmed for this time" });
  await bookings.updateOne({ _id: booking._id }, { $set: { status } });
  res.json({ ok: true });
});

app.get("/", (req, res) => res.send("StudioSpace server is running"));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ message: "Something went wrong" });
});

//app.listen(process.env.PORT || 5000, () => console.log("Server started"));


const PORT = process.env.PORT || 5000;

connectDB()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });
  })
  .catch((error) => {
    console.error("Server startup failed:", error);
    process.exit(1);
  });