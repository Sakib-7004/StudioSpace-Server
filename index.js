
import express from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import { ObjectId } from "mongodb";
import { toNodeHandler, fromNodeHeaders } from "better-auth/node";
import { auth, db, connectDB } from "./auth.js";

const app = express();

const studios = db.collection("studios");
const bookings = db.collection("bookings");

// Connect to MongoDB before handling any request.
// This also ensures Better Auth can access the database.
app.use(async (req, res, next) => {
  try {
    await connectDB();
    next();
  } catch (error) {
    console.error("Database connection error:", error);
    res.status(503).json({
      message: "Database connection unavailable",
    });
  }
});

// Better Auth routes must come before express.json().
app.all("/api/auth/*splat", toNodeHandler(auth));

app.use(express.json());
app.use(cookieParser());

const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.CLIENT_URL?.startsWith("https://") ?? false,
};

// Create a JWT cookie for a logged-in user.
app.post("/api/jwt", async (req, res) => {
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });

  if (!session) {
    return res.status(401).json({
      message: "Unauthorized",
    });
  }

  const { email, name } = session.user;

  const token = jwt.sign(
    { email, name },
    process.env.JWT_SECRET,
    { expiresIn: "1d" }
  );

  res
    .cookie("token", token, {
      ...cookieOptions,
      maxAge: 86400000,
    })
    .json({ ok: true });
});

app.post("/api/logout", (req, res) => {
  res
    .clearCookie("token", cookieOptions)
    .json({ ok: true });
});

// Verify JWT authentication.
function verify(req, res, next) {
  try {
    req.user = jwt.verify(
      req.cookies.token,
      process.env.JWT_SECRET
    );

    next();
  } catch {
    res.status(401).json({
      message: "Unauthorized",
    });
  }
}

// Only accept the fields expected from the studio form.
function studioData(body) {
  const {
    title,
    category,
    image,
    location,
    overview,
  } = body;

  return {
    title,
    category,
    image,
    location,
    overview,
    gallery: body.gallery || [],
    amenities: body.amenities || [],
    rate: Number(body.rate),
    deposit: Number(body.deposit),
    capacity: Number(body.capacity),
  };
}

/* ---------- Studios ---------- */

// Get all studios.
app.get("/api/studios", async (req, res) => {
  const { search, category, limit } = req.query;

  const query = {};

  if (category) {
    query.category = category;
  }

  if (search) {
    const safe = String(search).replace(
      /[.*+?^${}()|[\]\\]/g,
      "\\$&"
    );

    query.$or = [
      {
        title: {
          $regex: safe,
          $options: "i",
        },
      },
      {
        location: {
          $regex: safe,
          $options: "i",
        },
      },
    ];
  }

  const list = await studios
    .find(query)
    .sort({ rating: -1, _id: -1 })
    .limit(Number(limit) || 0)
    .toArray();

  res.json(list);
});

// Get a single studio.
app.get("/api/studios/:id", async (req, res) => {
  const studio = await studios.findOne({
    _id: new ObjectId(req.params.id),
  });

  if (!studio) {
    return res.status(404).json({
      message: "Studio not found",
    });
  }

  res.json(studio);
});

// Get studios belonging to the logged-in host.
app.get("/api/my-studios", verify, async (req, res) => {
  const list = await studios
    .find({ ownerEmail: req.user.email })
    .toArray();

  res.json(list);
});

// Create a studio.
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

// Update a studio.
app.patch("/api/studios/:id", verify, async (req, res) => {
  const result = await studios.updateOne(
    {
      _id: new ObjectId(req.params.id),
      ownerEmail: req.user.email,
    },
    {
      $set: studioData(req.body),
    }
  );

  if (!result.matchedCount) {
    return res.status(403).json({
      message: "This is not your studio",
    });
  }

  res.json(result);
});

// Delete a studio.
app.delete("/api/studios/:id", verify, async (req, res) => {
  const result = await studios.deleteOne({
    _id: new ObjectId(req.params.id),
    ownerEmail: req.user.email,
  });

  if (!result.deletedCount) {
    return res.status(403).json({
      message: "This is not your studio",
    });
  }

  res.json(result);
});

// Add a studio review.
app.post(
  "/api/studios/:id/reviews",
  verify,
  async (req, res) => {
    const _id = new ObjectId(req.params.id);

    const review = {
      name: req.user.name,
      stars: Math.min(
        5,
        Math.max(1, Number(req.body.stars) || 5)
      ),
      text: req.body.text,
    };

    await studios.updateOne(
      { _id },
      { $push: { reviews: review } }
    );

    const studio = await studios.findOne({ _id });

    if (!studio || !studio.reviews?.length) {
      return res.status(404).json({
        message: "Studio not found",
      });
    }

    const rating =
      studio.reviews.reduce(
        (sum, item) => sum + item.stars,
        0
      ) / studio.reviews.length;

    await studios.updateOne(
      { _id },
      {
        $set: {
          rating: Number(rating.toFixed(1)),
        },
      }
    );

    res.json({ ok: true });
  }
);

/* ---------- Bookings ---------- */

// Find overlapping confirmed bookings.
function findClash(studioId, date, start, end) {
  return bookings.findOne({
    studioId,
    date,
    status: "Confirmed",
    start: { $lt: end },
    end: { $gt: start },
  });
}

// Create a booking.
app.post("/api/bookings", verify, async (req, res) => {
  const { studioId, date } = req.body;

  const start = Number(req.body.start);
  const end = Number(req.body.end);

  const today = new Date().toISOString().slice(0, 10);

  if (
    !date ||
    date < today ||
    !(start >= 0 && end <= 24 && start < end)
  ) {
    return res.status(400).json({
      message: "Choose a valid date and time",
    });
  }

  if (!ObjectId.isValid(studioId)) {
    return res.status(400).json({
      message: "Invalid studio ID",
    });
  }

  const studio = await studios.findOne({
    _id: new ObjectId(studioId),
  });

  if (!studio) {
    return res.status(404).json({
      message: "Studio not found",
    });
  }

  if (
    await findClash(studioId, date, start, end)
  ) {
    return res.status(409).json({
      message: "This time is already booked. Pick another slot.",
    });
  }

  await bookings.insertOne({
    studioId,
    date,
    start,
    end,
    title: studio.title,
    total:
      (end - start) * studio.rate + studio.deposit,
    userEmail: req.user.email,
    ownerEmail: studio.ownerEmail,
    status: "Pending",
  });

  res.status(201).json({ ok: true });
});

// Get bookings made by the logged-in user.
app.get("/api/my-bookings", verify, async (req, res) => {
  const list = await bookings
    .find({ userEmail: req.user.email })
    .sort({ date: -1 })
    .toArray();

  res.json(list);
});

// Get bookings for the logged-in host.
app.get("/api/host-bookings", verify, async (req, res) => {
  const list = await bookings
    .find({ ownerEmail: req.user.email })
    .sort({ date: -1 })
    .toArray();

  res.json(list);
});

// Update booking status.
app.patch("/api/bookings/:id", verify, async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) {
    return res.status(400).json({
      message: "Invalid booking ID",
    });
  }

  const booking = await bookings.findOne({
    _id: new ObjectId(req.params.id),
  });

  if (!booking) {
    return res.status(404).json({
      message: "Booking not found",
    });
  }

  const { status } = req.body;

  const isHost =
    booking.ownerEmail === req.user.email;

  const allowed =
    (
      status === "Cancelled" &&
      booking.status === "Pending" &&
      (
        isHost ||
        booking.userEmail === req.user.email
      )
    ) ||
    (
      status === "Confirmed" &&
      booking.status === "Pending" &&
      isHost
    ) ||
    (
      status === "Completed" &&
      booking.status === "Confirmed" &&
      isHost
    );

  if (!allowed) {
    return res.status(403).json({
      message: "You cannot do this",
    });
  }

  if (
    status === "Confirmed" &&
    await findClash(
      booking.studioId,
      booking.date,
      booking.start,
      booking.end
    )
  ) {
    return res.status(409).json({
      message: "Another booking is already confirmed for this time",
    });
  }

  await bookings.updateOne(
    { _id: booking._id },
    { $set: { status } }
  );

  res.json({ ok: true });
});

// Health-check route.
app.get("/", (req, res) => {
  res.send("StudioSpace server is running");
});

// Error handler.
app.use((err, req, res, next) => {
  console.error(err);

  res.status(500).json({
    message: "Something went wrong",
  });
});

// Vercel uses this exported Express application.
// Local development uses app.listen().
export default app;

if (!process.env.VERCEL) {
  const PORT = process.env.PORT || 5000;

  connectDB()
    .then(() => {
      app.listen(PORT, () => {
        console.log(
          `StudioSpace server running on port ${PORT}`
        );
      });
    })
    .catch((error) => {
      console.error(
        "Server startup failed:",
        error
      );

      process.exit(1);
    });
}
