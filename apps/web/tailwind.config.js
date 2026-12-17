import formsPlugin from "@tailwindcss/forms";

export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "#101416",
        surface: "#171c1f",
        elevated: "#1d2427",
        line: "#293235",
        muted: "#89969a",
        accent: "#48d6bd"
      }
    }
  },
  plugins: [formsPlugin]
};
