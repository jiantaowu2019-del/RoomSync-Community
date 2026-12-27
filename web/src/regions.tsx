import type { RegionState } from './api'

export function regionName(states: RegionState[], countyId: string | null) {
  const state = states.find(item => item.counties.some(county => county.id === countyId))
  const county = state?.counties.find(item => item.id === countyId)
  return county && state ? `${county.name}, ${state.name}` : null
}

export function RegionPicker({ states, stateId, countyId, onState, onCounty, filter = false, required = false }: {
  states: RegionState[]
  stateId: string
  countyId: string
  onState: (id: string) => void
  onCounty: (id: string) => void
  filter?: boolean
  required?: boolean
}) {
  const counties = states.find(state => state.id === stateId)?.counties ?? []
  return <>
    <label className="rs-field">State
      <select value={stateId} required={required} onChange={event => onState(event.target.value)}>
        <option value="">{filter ? 'All states' : 'Choose a state'}</option>
        {states.map(state => <option key={state.id} value={state.id}>{state.name}</option>)}
      </select>
    </label>
    <label className="rs-field">County
      <select value={countyId} required={required} disabled={!stateId} onChange={event => onCounty(event.target.value)}>
        <option value="">{filter ? 'All counties' : 'Choose a county'}</option>
        {counties.map(county => <option key={county.id} value={county.id}>{county.name}</option>)}
      </select>
    </label>
  </>
}
