export function VenueMap({ name, address, mapUrl }: { name: string; address: string; mapUrl?: string | null }) {
  const query = new URLSearchParams({ api: '1', query: name + ', ' + address })
  return <a className="rs-button" href={mapUrl ?? 'https://www.google.com/maps/search/?' + query}
    target="_blank" rel="noopener noreferrer">View on map</a>
}

export function VenueEvidence({ name, address, county, evidence, mapUrl }: {
  name: string; address: string | null; county: string; evidence: string | null; mapUrl?: string | null
}) {
  return <>
    <dl className="rs-guide-evidence">
      <div><dt>Venue name</dt><dd>{name}</dd></div>
      <div><dt>Public address</dt><dd>{address || 'Address unavailable'}</dd></div>
      <div><dt>County</dt><dd>{county}</dd></div>
      <div><dt>Submitted evidence</dt><dd>{evidence
        ? <a href={evidence} target="_blank" rel="noopener noreferrer">{evidence}</a> : 'No evidence link'}</dd></div>
    </dl>
    {address && <div className="rs-actions"><VenueMap name={name} address={address} mapUrl={mapUrl} /></div>}
  </>
}
