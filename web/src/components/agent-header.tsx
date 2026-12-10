import type { PublicSettings } from '@/api';

/** The model's label as the admin named it, or its id. */
export const modelLabel = (settings: PublicSettings, model: string) =>
	settings.models.find((m) => m.id === model)?.label ?? model;
