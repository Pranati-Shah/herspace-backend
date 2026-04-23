const ZonesTracker = require("../models/ZonesTracker");
const RapidFire = require("../models/RapidFire");

const ZONE_DISPLAY_NAMES = {
  healthy: "stabilize and recover",
  mild: "support sensitivity",
  moderate: "build consisteny",
  high: "maintain and optimize",
};

function getZoneDisplayName(zone) {
  return ZONE_DISPLAY_NAMES[zone] || zone;
}

function shouldShowDoctorPart(zone) {
  return zone === "moderate" || zone === "high";
}

function requireDoctorKeyIfConfigured(req, res) {
  // Keep it simple: if a key is configured, require it. If not configured, allow.
  const expected = process.env.DOCTOR_DASHBOARD_KEY;
  if (!expected) return null;
  const provided = req.headers["x-doctor-key"];
  if (!provided || provided !== expected) {
    return res.status(401).json({ message: "Unauthorized." });
  }
  return null;
}

function buildRapidFirePatterns(latestRapidFire) {
  if (!latestRapidFire) return [];

  const rf = typeof latestRapidFire.toObject === "function"
    ? latestRapidFire.toObject()
    : latestRapidFire;

  const symptoms = Array.isArray(rf.detectedSymptoms) ? rf.detectedSymptoms : [];
  const lifestyleAnswers = Array.isArray(rf.lifestyleAnswers) ? rf.lifestyleAnswers : [];

  const has = (key) => symptoms.includes(key);
  const patterns = [];

  if (has("irregularPeriods")) {
    patterns.push({
      type: "alert",
      icon: "📅",
      title: "Cycle Pattern",
      text: "Irregular cycles can be a hallmark of PCOD and often point to ovulation imbalance.",
    });
  }

  if (has("hairThinning") && has("facialHair")) {
    patterns.push({
      type: "info",
      icon: "💆‍♀️",
      title: "Hair Pattern",
      text: "Scalp thinning combined with facial hair growth is a classic androgen excess pattern common in PCOD.",
    });
  }

  if (has("acne") || has("darkPatches")) {
    patterns.push({
      type: "info",
      icon: "✨",
      title: "Skin & Hormones",
      text: "Persistent acne (especially jaw/chin) and dark patches are often androgen/insulin-driven and can signal hormonal imbalance.",
    });
  }

  if (has("weightGain") && has("darkPatches")) {
    patterns.push({
      type: "info",
      icon: "⚖️",
      title: "Weight & Insulin",
      text: "Weight gain along with dark patches can suggest insulin resistance — a common metabolic driver in PCOD.",
    });
  }

  if (has("moodSwings")) {
    patterns.push({
      type: "info",
      icon: "🧠",
      title: "Mood Pattern",
      text: "Mood swings can track with hormonal fluctuations and higher cortisol — stress and sleep support can help a lot.",
    });
  }

  if (has("ovulationIssues")) {
    patterns.push({
      type: "alert",
      icon: "🥚",
      title: "Ovulation Pattern",
      text: "Difficulty with ovulation can be a strong PCOD signal. Tracking ovulation signs and consulting a clinician can clarify next steps.",
    });
  }

  const answerIsOften = (a) => {
    const v = String(a || "").toLowerCase();
    return v === "often" || v === "always";
  };

  const sleepQ = lifestyleAnswers.find((l) => l.question?.toLowerCase().includes("sleep"));
  if (sleepQ && answerIsOften(sleepQ.answer)) {
    patterns.push({
      type: "tip",
      icon: "😴",
      title: "Sleep Pattern",
      text: "Poor sleep can worsen insulin sensitivity and cortisol — 7–8 hours consistently makes a measurable difference.",
    });
  }

  const stressQ = lifestyleAnswers.find((l) => l.question?.toLowerCase().includes("stress"));
  if (stressQ && answerIsOften(stressQ.answer)) {
    patterns.push({
      type: "tip",
      icon: "🌸",
      title: "Stress Pattern",
      text: "High stress elevates cortisol which can worsen PCOD symptoms — even 10 minutes daily of breathwork helps.",
    });
  }

  return patterns;
}

// GET /api/doctor/requests
// Returns all triggered doctor requests for review.
const listDoctorRequests = async (req, res) => {
  try {
    const authErr = requireDoctorKeyIfConfigured(req, res);
    if (authErr) return;

    const trackers = await ZonesTracker.find({
      "doctorRequest.triggered": true,
      "doctorRequest.status": "pending",
    })
      .sort({ "doctorRequest.triggeredAt": -1, updatedAt: -1 })
      .lean();

    const enriched = await Promise.all(trackers.map(async (tracker) => {
      const latestRF = await RapidFire.findOne({ userId: tracker.userId })
        .sort({ createdAt: -1 })
        .select("zone finalScore confidencePct detectedSymptoms lifestyleAnswers createdAt")
        .lean();

      const zone = tracker?.current?.zone || latestRF?.zone;
      return {
        userId: tracker.userId,
        trackerId: tracker._id,
        doctorRequest: tracker.doctorRequest,
        current: tracker.current
          ? {
              ...tracker.current,
              zoneDisplayName: getZoneDisplayName(tracker.current.zone),
              showDoctorPart: shouldShowDoctorPart(tracker.current.zone),
            }
          : null,
        actionPlan: tracker.actionPlan || null,
        latestRapidFire: latestRF
          ? {
              ...latestRF,
              zoneDisplayName: getZoneDisplayName(latestRF.zone),
              showDoctorPart: shouldShowDoctorPart(latestRF.zone),
            }
          : null,
        patterns: buildRapidFirePatterns(latestRF),
        zoneDisplayName: getZoneDisplayName(zone),
        showDoctorPart: shouldShowDoctorPart(zone),
      };
    }));

    return res.status(200).json({ requests: enriched, total: enriched.length });
  } catch (err) {
    console.error("listDoctorRequests error:", err.message);
    return res.status(500).json({ message: "Server error." });
  }
};

// POST /api/doctor/requests/:userId/respond
// Body: { doctorResponse }
const respondToDoctorRequest = async (req, res) => {
  try {
    const authErr = requireDoctorKeyIfConfigured(req, res);
    if (authErr) return;

    const { userId } = req.params;
    const { doctorResponse } = req.body || {};
    if (!doctorResponse || String(doctorResponse).trim().length < 3) {
      return res.status(400).json({ message: "doctorResponse is required." });
    }

    const updated = await ZonesTracker.findOneAndUpdate(
      { userId, "doctorRequest.triggered": true },
      {
        $set: {
          "doctorRequest.status": "responded",
          "doctorRequest.doctorResponse": String(doctorResponse).trim(),
        },
      },
      { returnDocument: "after" }
    ).lean();

    if (!updated) return res.status(404).json({ message: "Request not found." });
    return res.status(200).json({ message: "Response saved.", tracker: updated });
  } catch (err) {
    console.error("respondToDoctorRequest error:", err.message);
    return res.status(500).json({ message: "Server error." });
  }
};

// GET /api/doctor/me
// Normal user flow: fetch *my* doctor request + patterns (no special keys).
const getMyDoctorRequest = async (req, res) => {
  try {
    const tracker = await ZonesTracker.findOne({ userId: req.user.id }).lean();
    if (!tracker?.doctorRequest?.triggered) {
      return res.status(200).json({ hasDoctorRequest: false });
    }

    const latestRF = await RapidFire.findOne({ userId: req.user.id })
      .sort({ createdAt: -1 })
      .select("zone finalScore confidencePct detectedSymptoms lifestyleAnswers createdAt")
      .lean();

    const zone = tracker?.current?.zone || latestRF?.zone;

    return res.status(200).json({
      hasDoctorRequest: true,
      doctorRequest: tracker.doctorRequest,
      current: tracker.current
        ? {
            ...tracker.current,
            zoneDisplayName: getZoneDisplayName(tracker.current.zone),
            showDoctorPart: shouldShowDoctorPart(tracker.current.zone),
          }
        : null,
      actionPlan: tracker.actionPlan || null,
      latestRapidFire: latestRF
        ? {
            ...latestRF,
            zoneDisplayName: getZoneDisplayName(latestRF.zone),
            showDoctorPart: shouldShowDoctorPart(latestRF.zone),
          }
        : null,
      patterns: buildRapidFirePatterns(latestRF),
      zoneDisplayName: getZoneDisplayName(zone),
      showDoctorPart: shouldShowDoctorPart(zone),
    });
  } catch (err) {
    console.error("getMyDoctorRequest error:", err.message);
    return res.status(500).json({ message: "Server error." });
  }
};

module.exports = { listDoctorRequests, respondToDoctorRequest, getMyDoctorRequest };

