import { detectIncognito, WORKSPACE_URL } from "../src/services/workspace";

// Bookmarks from the original root-hosted workspace can carry the private session flag in the query or fragment.
if (detectIncognito(window.location)) window.location.replace(`${WORKSPACE_URL}${location.search}${location.hash}`);
