// Keep is Notes since 4.4. Old links, widgets, reminders and shares still come here.
import { redirect } from '@sveltejs/kit';

export const load = ({ url }) => redirect(307, `/notes${url.search}`);
