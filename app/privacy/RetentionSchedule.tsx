import { Clock } from "lucide-react";

export function RetentionSchedule() {
  return (
    <section className="mb-12 bg-white border border-[#E5E5E5] rounded-2xl p-6 shadow-sm">
      <h2 className="text-xl font-bold mb-4 flex items-center gap-2">
        <Clock size={20} className="text-[#0F766E]" />
        Official Retention Schedule
      </h2>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm border-collapse">
          <thead>
            <tr className="border-b border-[#EEE] text-xs font-semibold text-[#888] uppercase tracking-wider">
              <th className="py-3 px-2">Data Category</th>
              <th className="py-3 px-2">Storage Layer</th>
              <th className="py-3 px-2">Retention Period</th>
              <th className="py-3 px-2">Deletion Mechanism</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#F0F0F0] text-xs text-[#444]">
            <tr>
              <td className="py-3 px-2 font-medium text-[#0F0F14]">User Profile</td>
              <td className="py-3 px-2">Database (`users`)</td>
              <td className="py-3 px-2">Retained while active</td>
              <td className="py-3 px-2">Purged on account deletion</td>
            </tr>
            <tr>
              <td className="py-3 px-2 font-medium text-[#0F0F14]">Receipt Attachments</td>
              <td className="py-3 px-2">Private Storage</td>
              <td className="py-3 px-2">Up to 730 days</td>
              <td className="py-3 px-2">Automated sweep or user delete</td>
            </tr>
            <tr>
              <td className="py-3 px-2 font-medium text-[#0F0F14]">Trip Invitations</td>
              <td className="py-3 px-2">Database (`trip_invites`)</td>
              <td className="py-3 px-2">7 days default</td>
              <td className="py-3 px-2">Immediate revoke; 30d cleanup</td>
            </tr>
            <tr>
              <td className="py-3 px-2 font-medium text-[#0F0F14]">Audit & Export Logs</td>
              <td className="py-3 px-2">Database (`audit_events`)</td>
              <td className="py-3 px-2">90 days</td>
              <td className="py-3 px-2">Rolling automated purge</td>
            </tr>
            <tr>
              <td className="py-3 px-2 font-medium text-[#0F0F14]">Auth Challenges</td>
              <td className="py-3 px-2">Database (`auth_challenges`)</td>
              <td className="py-3 px-2">5 minutes</td>
              <td className="py-3 px-2">Purged upon verification</td>
            </tr>
            <tr>
              <td className="py-3 px-2 font-medium text-[#0F0F14]">Database Backups</td>
              <td className="py-3 px-2">Encrypted Storage</td>
              <td className="py-3 px-2">30 days</td>
              <td className="py-3 px-2">Rolling backup cycle rotation</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
