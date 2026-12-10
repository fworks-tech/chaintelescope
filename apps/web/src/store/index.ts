import { configureStore } from "@reduxjs/toolkit";
import { authReducer } from "./auth/authSlice.js";
import { newsReducer } from "./news/newsSlice.js";
import { paperReducer } from "./paper/paperSlice.js";
import { scansReducer } from "./scans/scansSlice.js";
import { uploadProgressReducer } from "./uploadProgress/uploadProgressSlice.js";

export const store = configureStore({
  reducer: {
    auth: authReducer,
    news: newsReducer,
    paper: paperReducer,
    scans: scansReducer,
    uploadProgress: uploadProgressReducer,
  },
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
