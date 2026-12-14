import React from 'react'
import ReactDOM from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router-dom'
import App from './App'
import ErrorBoundary from './components/ErrorBoundary'
import { ConfirmProvider } from './components/ConfirmProvider'
import { UnsavedChangesProvider } from './components/UnsavedChanges'
import { AuthProvider } from './context/AuthContext'
import { SiteProvider } from './context/SiteContext'
import { BrandingProvider } from './context/BrandingContext'
import { InventoryProvider } from './context/InventoryContext'
import { TourProvider } from './components/Tour'
import './index.css'
import { installKeyboardInset } from './utils/keyboardInset'

// phones: lift bottom-pinned dialogs / bars above the on-screen keyboard (see utils/keyboardInset.js)
installKeyboardInset()

// After a new release the old hashed chunk files are gone. A tab that was left open then fails when it
// lazy-loads a page. Reload once (sessionStorage guard against a loop) so it picks up the new version.
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault()
  try {
    if (sessionStorage.getItem('inventory_chunk_reload')) return
    sessionStorage.setItem('inventory_chunk_reload', '1')
    setTimeout(() => sessionStorage.removeItem('inventory_chunk_reload'), 10_000)
  } catch {
    /* storage unavailable: still try once */
  }
  window.location.reload()
})

// Everything lives under one catch-all route; <App /> holds the real route table. A "data router" (instead of
// <BrowserRouter>) is what lets the app stop people from leaving a half-filled form by accident
// (components/UnsavedChanges.jsx) - React Router only supports that with this kind of router.
function Root() {
  return (
    <ErrorBoundary>
      <ConfirmProvider>
        <UnsavedChangesProvider>
          <BrandingProvider>
            <AuthProvider>
              <SiteProvider>
                <InventoryProvider>
                  <TourProvider>
                    <App />
                  </TourProvider>
                </InventoryProvider>
              </SiteProvider>
            </AuthProvider>
          </BrandingProvider>
        </UnsavedChangesProvider>
      </ConfirmProvider>
    </ErrorBoundary>
  )
}

const router = createBrowserRouter([{ path: '*', element: <Root /> }])

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>,
)
