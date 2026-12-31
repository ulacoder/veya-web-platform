// Which phone and adapter this browser takes its photos with. The list itself belongs to the clinic.
import { readSetting, writeSetting } from "@/lib/storage";

export type Device = { id: string; phone: string; lens: string; adapterVersion: string };
const key = (clinicId: string) => `veya_device_${clinicId}`;
export const readDevice = (clinicId: string) => readSetting(key(clinicId)) || undefined;
export const saveDevice = (clinicId: string, id: string) => writeSetting(key(clinicId), id || null);
