"use client";

// One line-icon set for the whole app. Screens keep using the short names they
// always had ("beach", "tile_apply_leave"…); this maps each to its icon.

import { Contrast, Download, Stethoscope,
  Archive, ArchiveRestore, BadgeCheck, BedDouble, Bell, Building2, Calendar, CalendarCheck, CalendarCheck2, CalendarClock, CalendarCog, CalendarDays, CalendarRange, CalendarSync, CalendarX2, Camera, ChartNoAxesColumn, CircleAlert,
  CircleCheck, CircleHelp, CirclePause, CircleX, Clock, ClipboardCheck, ClipboardList, CloudCheck, CloudOff, CloudUpload, Coins, Construction, CreditCard, Diff, DoorOpen, FileImage, FileText, FileUp, Fingerprint, Folder, FolderArchive,
  FolderOpen, Hourglass, House, IdCard, Inbox, Info, KeyRound, Landmark, Layers, LayoutGrid, List, ListPlus, ListTodo, Lock, LockKeyhole, LockKeyholeOpen, LogIn, LogOut, MapPin, MapPinHouse, MapPinOff, MapPinPlus, LocateFixed, Locate, Megaphone, NotebookPen,
  Package, Palmtree, PartyPopper, PiggyBank, Paperclip, Plane, Receipt, RotateCcwKey, Route, ScrollText, ServerCog, Settings, ShieldCheck, ShieldUser, Shield, Smartphone, SquareCheckBig, Sun, Table, Timer, TimerReset, TriangleAlert, User,
  UserPlus, UserSearch, UserX, Users, Wallet, Wifi, WifiOff, Zap, History, Briefcase, Armchair, SmartphoneNfc, Eye, type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  medical: Stethoscope, camera: Camera, contrast: Contrast,
  payslip: Receipt, documents: FileText, leave: Palmtree, office: Building2, shift: Clock, holiday: PartyPopper, outside: Route, audit: History,
  admin_panel_settings: ShieldUser, alt_route: Route, archive: Archive, assignment: ClipboardList, attach_file: Paperclip, badge: IdCard, bank: Landmark, beach: Palmtree, bolt: Zap, build_circle: ServerCog,
  calendar: Calendar, campaign: Megaphone, cancel: CircleX, celebration: PartyPopper, check_circle: CircleCheck, cloud_done: CloudCheck, cloud_off: CloudOff, cloud_upload: CloudUpload, construction: Construction, download: Download, credit_card: CreditCard,
  date_range: CalendarRange, description: FileText, edit_calendar: CalendarCog, edit_note: NotebookPen, error: CircleAlert, event_available: CalendarCheck, event_busy: CalendarX2, event_note: CalendarDays, event_repeat: CalendarSync, exposure: Diff,
  fact_check: ClipboardCheck, fingerprint: Fingerprint, flight_takeoff: Plane, folder: Folder, folder_open: FolderOpen, folder_zip: FolderArchive, gps_fixed: LocateFixed, gps_not_fixed: Locate, grid_view: LayoutGrid, groups: Users,
  help: CircleHelp, history: History, history_edu: ScrollText, home: House, hourglass: Hourglass, image: FileImage, inbox: Inbox, info: Info, insights: ChartNoAxesColumn, inventory_2: Package, layers: Layers, location: MapPin, location_on: MapPin,
  location_add: MapPinPlus, location_city: Building2, location_off: MapPinOff, lock: LockKeyhole, lock_open: LockKeyholeOpen, lock_reset: RotateCcwKey, login: LogIn, logout: LogOut, meeting_room: DoorOpen, my_location: MapPinHouse,
  notifications: Bell, password: KeyRound, pause_circle: CirclePause, payroll: Coins, person: User, person_add: UserPlus, person_off: UserX, person_search: UserSearch, phonelink_erase: SmartphoneNfc, phonelink_lock: Lock, photo_camera: Camera,
  picture_as_pdf: FileText, playlist_add: ListPlus, policy: ScrollText, preview: Eye, receipt_long: Receipt, savings: PiggyBank, schedule: Clock, settings: Settings, settings_backup_restore: ArchiveRestore, shield: Shield, shield_check: ShieldCheck,
  smartphone: Smartphone, table_chart: Table, table_view: Table, task_alt: SquareCheckBig, timelapse: TimerReset, timer: Timer, upload_file: FileUp, verified: BadgeCheck, view_list: List, view_week: CalendarRange, wallet: Wallet,
  warning: TriangleAlert, wb_sunny: Sun, weekend: Armchair, wifi: Wifi, wifi_off: WifiOff, work: Briefcase, bed: BedDouble, todo: ListTodo,
  holiday_calendar: Palmtree, tile_apply_leave: Plane, tile_fix_punch: Fingerprint, tile_leave_balance: Layers, tile_my_attendance: CalendarDays, tile_my_requests: FileText, tile_my_salary: Wallet, tile_payslips: Receipt,
  tile_review_requests: CalendarCheck2, tile_team_hours: CalendarClock,
};

export const hasIcon = (name: string) => name in ICONS;

export function Icon({ name, size = 21, className, alt = "" }: { name: string; size?: number; className?: string; alt?: string }) {
  const C = ICONS[name] ?? CircleAlert;
  const label = alt ? { role: "img", "aria-label": alt } : { "aria-hidden": true };
  return <C size={size} strokeWidth={size >= 40 ? 1.4 : 1.75} className={className} {...label} />;
}
