import { useEffect, useState } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import ProtectedRoute from '@/components/layout/ProtectedRoute'
import AdminRoute from '@/components/layout/AdminRoute'
import CompanyRoute from '@/components/layout/CompanyRoute'
import AppShell from '@/components/layout/AppShell'
import Login from '@/pages/Login'
import SetupAdmin from '@/pages/SetupAdmin'
import Dashboard from '@/pages/Dashboard'
import Convert from '@/pages/Convert'
import Users from '@/pages/settings/Users'
import Customers from '@/pages/settings/Customers'
import UnitOfMeasure from '@/pages/settings/UnitOfMeasure'
import ManufacturerMappings from '@/pages/settings/ManufacturerMappings'
import Advanced from '@/pages/settings/Advanced'
import ProductRegistry from '@/pages/settings/ProductRegistry'
import RfqDashboard from '@/pages/pm/RfqDashboard'
import MoStatus from '@/pages/pm/MoStatus'
import MoStatusDashboard from '@/pages/pm/MoStatusDashboard'
import GrValue from '@/pages/pm/GrValue'
import GrValueDashboard from '@/pages/pm/GrValueDashboard'
import MaterialShortage from '@/pages/pm/MaterialShortage'
import MaterialShortageDashboard from '@/pages/pm/MaterialShortageDashboard'
import Attendance from '@/pages/pm/Attendance'
import AttendanceDashboard from '@/pages/pm/AttendanceDashboard'
import BomChecker from '@/pages/pei/BomChecker'
import BomCheckerDashboard from '@/pages/pei/BomCheckerDashboard'
import SourceRawMaterialsDashboard from '@/pages/source-raw-materials/Dashboard'
import SourceRawMaterialsSearch from '@/pages/source-raw-materials/Search'
import api from '@/lib/api'

export default function App() {
  const { loading } = useAuth()
  const [setupRequired, setSetupRequired] = useState(false)
  const [setupChecked, setSetupChecked] = useState(false)

  useEffect(() => {
    api.get('/setup/status')
      .then(r => setSetupRequired(r.data.setupRequired))
      .catch(() => setSetupRequired(true)) // fail-safe: treat unreachable server as setup-required
      .finally(() => setSetupChecked(true))
  }, [])

  if (loading || !setupChecked) {
    return (
      <div className="h-screen flex items-center justify-center bg-navy-950">
        <div className="animate-spin w-8 h-8 border-4 border-electric-400 border-t-transparent rounded-full" />
      </div>
    )
  }

  if (setupRequired) return <Navigate to="/setup" replace />

  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/setup" element={<SetupAdmin />} />
      <Route element={<ProtectedRoute />}>
        <Route element={<AppShell />}>
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/convert" element={<Convert />} />
          <Route element={<CompanyRoute company="PEI" />}>
            <Route path="/pei/bom-checker" element={<BomChecker />} />
            <Route element={<AdminRoute />}>
              <Route path="/pei/bom-checker/dashboard" element={<BomCheckerDashboard />} />
            </Route>
          </Route>
          <Route element={<CompanyRoute company="PM" />}>
            <Route path="/pm/rfq-dashboard" element={<RfqDashboard />} />
            <Route path="/pm/mo-status" element={<MoStatus />} />
            <Route path="/pm/gr-value" element={<GrValue />} />
            <Route path="/pm/material-shortage" element={<MaterialShortage />} />
            <Route path="/pm/attendance" element={<Attendance />} />
            <Route element={<AdminRoute />}>
              <Route path="/pm/mo-status/dashboard" element={<MoStatusDashboard />} />
              <Route path="/pm/gr-value/dashboard" element={<GrValueDashboard />} />
              <Route path="/pm/material-shortage/dashboard" element={<MaterialShortageDashboard />} />
              <Route path="/pm/attendance/dashboard" element={<AttendanceDashboard />} />
            </Route>
          </Route>
          <Route path="/source-raw-materials/dashboard" element={<SourceRawMaterialsDashboard />} />
          <Route path="/source-raw-materials/search" element={<SourceRawMaterialsSearch />} />
          <Route path="/settings/customers" element={<Customers />} />
          <Route path="/settings/unit-of-measure" element={<UnitOfMeasure />} />
          <Route path="/settings/manufacturer-mappings" element={<ManufacturerMappings />} />
          <Route path="/settings/product-registry" element={<ProductRegistry />} />
          <Route element={<AdminRoute />}>
            <Route path="/settings/users" element={<Users />} />
            <Route path="/settings/advanced" element={<Advanced />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  )
}
